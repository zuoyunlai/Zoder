//! Team asset package export/import (R4-2).
//!
//! A package is one versioned JSON document containing supported files under
//! the workspace `.zoder/` directory (command rules, shared skills, recipes,
//! context) and the non-secret structure of local-host MCP registry entries.
//! Credential values never enter the package: asset contents pass through the
//! existing token redaction patterns and MCP entries only keep names.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const VERSION: u32 = 1;
pub const MAX_BUNDLE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_FILES: usize = 500;
const MAX_PATH_CHARS: usize = 512;

const SUPPORTED_FILES: [&str; 1] = ["command_rules.yaml"];
const SUPPORTED_DIRS: [&str; 3] = ["library/skills", "recipes", "context"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAsset {
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMcpEntry {
    pub host_id: String,
    pub server_id: String,
    pub name: String,
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env_names: Vec<String>,
    #[serde(default)]
    pub header_names: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAssetsBundle {
    pub version: u32,
    pub exported_at: u64,
    pub app_version: String,
    #[serde(default)]
    pub assets: Vec<TeamAsset>,
    #[serde(default)]
    pub mcp: Vec<TeamMcpEntry>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAssetPlanItem {
    pub path: String,
    /// `added | replaced | conflict | skipped`.
    pub status: String,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMcpPlanItem {
    pub server_id: String,
    pub name: String,
    /// `added | skipped`.
    pub status: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAssetsPlan {
    pub assets: Vec<TeamAssetPlanItem>,
    pub mcp: Vec<TeamMcpPlanItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAssetsApplyResult {
    pub written: u32,
    pub replaced: u32,
    pub skipped: u32,
    pub backed_up: u32,
    pub mcp_added: u32,
    pub mcp_skipped: u32,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn hash_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn is_supported_relative(path: &str) -> bool {
    if SUPPORTED_FILES.contains(&path) {
        return true;
    }
    SUPPORTED_DIRS
        .iter()
        .any(|dir| path.starts_with(&format!("{dir}/")))
}

/// Lexically validates a package-relative path and returns it as a relative
/// path with `/` separators. Rejects absolute paths, `..`, drive/ADS colons and
/// unsupported prefixes.
fn safe_relative_path(path: &str) -> Result<(String, PathBuf), String> {
    if path.is_empty() || path.len() > MAX_PATH_CHARS {
        return Err("资产路径为空或过长".to_string());
    }
    if path.starts_with('/') || path.starts_with('\\') || path.contains(':') {
        return Err(format!("资产路径不合法：{path}"));
    }
    let normalized = path.replace('\\', "/");
    if normalized.contains('\0') {
        return Err(format!("资产路径不合法：{path}"));
    }
    let mut out = PathBuf::new();
    for component in Path::new(&normalized).components() {
        match component {
            Component::Normal(part) => {
                let text = part
                    .to_str()
                    .ok_or_else(|| "资产路径不是 UTF-8".to_string())?;
                if text.is_empty() || text == "." || text == ".." {
                    return Err(format!("资产路径包含不允许的部分：{path}"));
                }
                out.push(part);
            }
            _ => return Err(format!("资产路径必须位于 .zoder 内：{path}")),
        }
    }
    if !is_supported_relative(&normalized) {
        return Err(format!("资产路径不在受支持范围：{path}"));
    }
    Ok((normalized, out))
}

fn collect_file(
    zoder_root: &Path,
    root_canonical: &Path,
    path: &Path,
    assets: &mut Vec<TeamAsset>,
) -> Result<(), String> {
    let _ = zoder_root;
    if assets.len() >= MAX_FILES {
        return Err(format!("资产文件数量超过上限 {MAX_FILES}"));
    }
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(format!("资产文件必须是普通文件：{}", path.display()));
    }
    if metadata.len() > MAX_FILE_BYTES as u64 {
        return Err(format!("资产文件超过 2 MiB：{}", path.display()));
    }
    let canonical = path.canonicalize().map_err(|error| error.to_string())?;
    if !canonical.starts_with(root_canonical) {
        return Err(format!("资产文件逃出 .zoder 目录：{}", path.display()));
    }
    let bytes = fs::read(&canonical).map_err(|error| error.to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| "资产文件不是 UTF-8".to_string())?;
    let relative = canonical
        .strip_prefix(root_canonical)
        .map_err(|_| "无法计算资产相对路径".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let (normalized, _) = safe_relative_path(&relative)?;
    let content = crate::redaction::redact(&text);
    assets.push(TeamAsset {
        sha256: hash_hex(&content),
        path: normalized,
        content,
    });
    Ok(())
}

fn collect_dir(
    zoder_root: &Path,
    root_canonical: &Path,
    dir: &Path,
    depth: usize,
    assets: &mut Vec<TeamAsset>,
) -> Result<(), String> {
    let _ = zoder_root;
    if depth > 8 {
        return Err("资产目录层级过深".to_string());
    }
    let metadata = fs::symlink_metadata(dir).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() {
        return Err(format!("资产目录不能是符号链接：{}", dir.display()));
    }
    if !metadata.is_dir() {
        return Ok(());
    }
    let canonical_dir = dir.canonicalize().map_err(|error| error.to_string())?;
    if !canonical_dir.starts_with(root_canonical) {
        return Err(format!("资产目录逃出 .zoder 目录：{}", dir.display()));
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(&canonical_dir)
        .map_err(|error| error.to_string())?
        .filter_map(|entry| entry.ok().map(|value| value.path()))
        .collect();
    entries.sort();
    for entry in entries {
        let metadata = fs::symlink_metadata(&entry).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err(format!("资产目录内不允许符号链接：{}", entry.display()));
        }
        if metadata.is_dir() {
            collect_dir(zoder_root, root_canonical, &entry, depth + 1, assets)?;
        } else if metadata.is_file() {
            collect_file(zoder_root, root_canonical, &entry, assets)?;
        }
    }
    Ok(())
}

fn redact_field(value: &str) -> String {
    crate::redaction::redact(value)
}

pub(crate) fn export_bundle(workspace: &Path, data_root: &Path) -> Result<String, String> {
    let zoder_root = workspace.join(".zoder");
    let mut assets = Vec::new();
    if zoder_root.exists() {
        let root_canonical = zoder_root
            .canonicalize()
            .map_err(|error| error.to_string())?;
        for file in SUPPORTED_FILES {
            let path = zoder_root.join(file);
            if path.exists() {
                collect_file(&zoder_root, &root_canonical, &path, &mut assets)?;
            }
        }
        for dir in SUPPORTED_DIRS {
            let path = zoder_root.join(dir);
            if path.exists() {
                collect_dir(&zoder_root, &root_canonical, &path, 0, &mut assets)?;
            }
        }
    }
    // Two supported roots could alias through a junction; reject duplicates.
    let mut seen = BTreeSet::new();
    for asset in &assets {
        if !seen.insert(asset.path.clone()) {
            return Err(format!("资产路径重复：{}", asset.path));
        }
    }
    let registry = crate::mcp_registry::load_registry(data_root).unwrap_or_default();
    let mcp: Vec<TeamMcpEntry> = registry
        .entries
        .into_iter()
        .filter(|entry| entry.host_id == "local")
        .map(|entry| TeamMcpEntry {
            host_id: entry.host_id,
            server_id: entry.server_id,
            name: entry.name,
            transport: entry.transport,
            command: redact_field(&entry.command),
            args: entry.args.iter().map(|arg| redact_field(arg)).collect(),
            url: redact_field(&entry.url),
            env_names: entry.env_names,
            header_names: entry.header_names,
        })
        .collect();
    let bundle = TeamAssetsBundle {
        version: VERSION,
        exported_at: now_secs(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        assets,
        mcp,
    };
    let text = serde_json::to_string_pretty(&bundle).map_err(|error| error.to_string())?;
    if text.len() > MAX_BUNDLE_BYTES {
        return Err("团队资产包超过 16 MiB 上限".to_string());
    }
    Ok(text)
}

fn parse_bundle(bundle: &str) -> Result<TeamAssetsBundle, String> {
    if bundle.len() > MAX_BUNDLE_BYTES {
        return Err("团队资产包超过 16 MiB 上限".to_string());
    }
    let mut parsed: TeamAssetsBundle = serde_json::from_str(bundle)
        .map_err(|error| format!("团队资产包不是合法 JSON：{error}"))?;
    if parsed.version != VERSION {
        return Err(format!("不支持的团队资产包版本：{}", parsed.version));
    }
    if parsed.assets.len() > MAX_FILES {
        return Err(format!("资产文件数量超过上限 {MAX_FILES}"));
    }
    let mut seen = BTreeSet::new();
    for asset in &mut parsed.assets {
        let (path, _) = safe_relative_path(&asset.path)?;
        if !seen.insert(path.clone()) {
            return Err(format!("资产路径重复：{path}"));
        }
        asset.path = path;
        if asset.content.len() > MAX_FILE_BYTES {
            return Err(format!("资产文件超过 2 MiB：{}", asset.path));
        }
        let digest = hash_hex(&asset.content);
        if !asset.sha256.is_empty() && asset.sha256 != digest {
            return Err(format!("资产校验和不匹配：{}", asset.path));
        }
        asset.sha256 = digest;
    }
    for entry in &mut parsed.mcp {
        if entry.host_id.len() > 64
            || entry.server_id.is_empty()
            || entry.server_id.len() > 128
            || entry.name.len() > 200
            || !matches!(entry.transport.as_str(), "stdio" | "http")
            || entry.command.len() > 2048
            || entry.url.len() > 2048
            || entry.args.len() > 64
            || entry.args.iter().any(|arg| arg.len() > 1024)
            || entry.env_names.len() > 64
            || entry.header_names.len() > 64
        {
            return Err(format!("MCP 条目字段不合法：{}", entry.server_id));
        }
        // The package is remote input: never carry a literal credential-like token.
        entry.command = redact_field(&entry.command);
        entry.url = redact_field(&entry.url);
        entry.args = entry.args.iter().map(|arg| redact_field(arg)).collect();
    }
    Ok(parsed)
}

fn ensure_within_zoder(workspace: &Path, relative: &Path) -> Result<PathBuf, String> {
    let workspace_canonical = workspace
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let zoder_root = workspace.join(".zoder");
    if zoder_root.exists() {
        let metadata = fs::symlink_metadata(&zoder_root).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err(".zoder 目录不能是符号链接".to_string());
        }
        let canonical_root = zoder_root
            .canonicalize()
            .map_err(|error| error.to_string())?;
        if !canonical_root.starts_with(&workspace_canonical) {
            return Err(".zoder 目录逃出工作区".to_string());
        }
    }
    let target = zoder_root.join(relative);
    // Check every existing ancestor below the workspace for symlink escape.
    let mut current = workspace.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err(format!("资产路径包含符号链接：{}", current.display()));
                }
                if metadata.is_dir() || current == target {
                    let canonical = current.canonicalize().map_err(|error| error.to_string())?;
                    if !canonical.starts_with(&workspace_canonical) {
                        return Err("资产路径逃出工作区".to_string());
                    }
                }
            }
            Err(_) => break,
        }
    }
    Ok(target)
}

fn build_plan(workspace: &Path, bundle: &TeamAssetsBundle) -> Result<TeamAssetsPlan, String> {
    let mut assets = Vec::new();
    for asset in &bundle.assets {
        let (_, relative) = safe_relative_path(&asset.path)?;
        let target = ensure_within_zoder(workspace, &relative)?;
        let item = match fs::read(&target) {
            Ok(bytes) => {
                let existing = String::from_utf8(bytes).unwrap_or_default();
                if existing == asset.content {
                    TeamAssetPlanItem {
                        path: asset.path.clone(),
                        status: "skipped".to_string(),
                        reason: Some("unchanged".to_string()),
                    }
                } else {
                    TeamAssetPlanItem {
                        path: asset.path.clone(),
                        status: "conflict".to_string(),
                        reason: Some("file differs".to_string()),
                    }
                }
            }
            Err(_) => TeamAssetPlanItem {
                path: asset.path.clone(),
                status: "added".to_string(),
                reason: None,
            },
        };
        assets.push(item);
    }
    let registry = crate::mcp_registry::load_registry(&crate::data_root()?).unwrap_or_default();
    let mut seen = BTreeSet::new();
    let mut mcp = Vec::new();
    for entry in &bundle.mcp {
        let exists = registry.entries.iter().any(|existing| {
            existing.host_id == entry.host_id && existing.server_id == entry.server_id
        });
        let duplicate = !seen.insert((entry.host_id.clone(), entry.server_id.clone()));
        mcp.push(TeamMcpPlanItem {
            server_id: entry.server_id.clone(),
            name: entry.name.clone(),
            status: if exists || duplicate {
                "skipped".to_string()
            } else {
                "added".to_string()
            },
        });
    }
    Ok(TeamAssetsPlan { assets, mcp })
}

fn apply_bundle(
    workspace: &Path,
    bundle: &TeamAssetsBundle,
    overwrite: &[String],
) -> Result<TeamAssetsApplyResult, String> {
    let overwrite_set: BTreeSet<&str> = overwrite.iter().map(String::as_str).collect();
    let backup_stamp = now_secs();
    let mut result = TeamAssetsApplyResult {
        written: 0,
        replaced: 0,
        skipped: 0,
        backed_up: 0,
        mcp_added: 0,
        mcp_skipped: 0,
    };
    for asset in &bundle.assets {
        let (_, relative) = safe_relative_path(&asset.path)?;
        let target = ensure_within_zoder(workspace, &relative)?;
        let existing = fs::read(&target)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok());
        match existing {
            Some(current) if current == asset.content => {
                result.skipped += 1;
            }
            Some(_) => {
                if !overwrite_set.contains(asset.path.as_str()) {
                    result.skipped += 1;
                    continue;
                }
                let backup = workspace
                    .join(".zoder")
                    .join(".team-assets-backup")
                    .join(backup_stamp.to_string())
                    .join(&relative);
                if let Some(parent) = backup.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                fs::copy(&target, &backup).map_err(|error| format!("无法备份资产：{error}"))?;
                result.backed_up += 1;
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                crate::fsutil::atomic_write(&target, asset.content.as_bytes())
                    .map_err(|error| error.to_string())?;
                result.replaced += 1;
            }
            None => {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                // Re-check containment after creating directories.
                let target = ensure_within_zoder(workspace, &relative)?;
                crate::fsutil::atomic_write(&target, asset.content.as_bytes())
                    .map_err(|error| error.to_string())?;
                result.written += 1;
            }
        }
    }
    let root = crate::data_root()?;
    let registry = crate::mcp_registry::load_registry(&root).unwrap_or_default();
    let mut seen = BTreeSet::new();
    for entry in &bundle.mcp {
        let key = (entry.host_id.clone(), entry.server_id.clone());
        if !seen.insert(key.clone())
            || registry.entries.iter().any(|existing| {
                existing.host_id == entry.host_id && existing.server_id == entry.server_id
            })
        {
            result.mcp_skipped += 1;
            continue;
        }
        let registry_entry = crate::mcp_registry::McpRegistryEntry {
            server_id: entry.server_id.clone(),
            host_id: entry.host_id.clone(),
            name: entry.name.clone(),
            transport: entry.transport.clone(),
            command: entry.command.clone(),
            args: entry.args.clone(),
            cwd: String::new(),
            url: entry.url.clone(),
            env_names: entry.env_names.clone(),
            header_names: entry.header_names.clone(),
            workspace_overrides: Vec::new(),
            status: "ok".to_string(),
            oauth: false,
            source: "imported".to_string(),
        };
        crate::mcp_registry::validate_entry(&registry_entry)?;
        crate::mcp_registry::upsert_entry(&root, registry_entry)?;
        result.mcp_added += 1;
    }
    Ok(result)
}

fn require_workspace_access(
    state: &crate::goose::BackendState,
    workspace: &str,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(state)?;
    crate::workspace_trust::require_trusted(&state.home, workspace, "读写工作区团队资产")?;
    crate::workspace::require_active_workspace(state, workspace)
}

#[tauri::command]
pub fn team_assets_export(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
) -> Result<String, String> {
    require_workspace_access(&state, &workspace)?;
    export_bundle(Path::new(&workspace), &crate::data_root()?)
}

#[tauri::command]
pub fn team_assets_import_plan(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    bundle: String,
) -> Result<TeamAssetsPlan, String> {
    require_workspace_access(&state, &workspace)?;
    let parsed = parse_bundle(&bundle)?;
    build_plan(Path::new(&workspace), &parsed)
}

#[tauri::command]
pub fn team_assets_import_apply(
    state: tauri::State<'_, crate::goose::BackendState>,
    workspace: String,
    bundle: String,
    overwrite: Option<Vec<String>>,
) -> Result<TeamAssetsApplyResult, String> {
    require_workspace_access(&state, &workspace)?;
    let parsed = parse_bundle(&bundle)?;
    apply_bundle(
        Path::new(&workspace),
        &parsed,
        &overwrite.unwrap_or_default(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-team-assets-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_bundle(bundle: &TeamAssetsBundle) -> String {
        serde_json::to_string(bundle).unwrap()
    }

    fn sample_bundle() -> TeamAssetsBundle {
        let token = format!("sk-{}", "a".repeat(30));
        let rules = format!("version: 1\nrules:\n  - pattern: [\"git\", \"push\"]\n    decision: prompt\n# leaked {token}\n");
        TeamAssetsBundle {
            version: VERSION,
            exported_at: 1,
            app_version: "0.4.0".into(),
            assets: vec![
                TeamAsset {
                    path: "command_rules.yaml".into(),
                    sha256: hash_hex(&rules),
                    content: rules,
                },
                TeamAsset {
                    path: "library/skills/demo/SKILL.md".into(),
                    sha256: hash_hex("# Demo\n"),
                    content: "# Demo\n".into(),
                },
            ],
            mcp: vec![TeamMcpEntry {
                host_id: "local".into(),
                server_id: "demo".into(),
                name: "Demo".into(),
                transport: "stdio".into(),
                command: "node".into(),
                args: vec!["server.js".into()],
                url: String::new(),
                env_names: vec!["DEMO_KEY".into()],
                header_names: vec![],
            }],
        }
    }

    #[test]
    fn exports_redacted_supported_assets_and_plans_additions() {
        let workspace = temp_root("export");
        let data = temp_root("export-data");
        fs::create_dir_all(workspace.join(".zoder").join("library/skills/demo")).unwrap();
        let token = format!("sk-{}", "a".repeat(30));
        fs::write(
            workspace.join(".zoder/command_rules.yaml"),
            format!("rules: []\n# {token}\n"),
        )
        .unwrap();
        fs::write(
            workspace.join(".zoder/library/skills/demo/SKILL.md"),
            "# Demo\n",
        )
        .unwrap();
        // Unsupported file is not exported.
        fs::write(workspace.join(".zoder/secret.txt"), "ignore").unwrap();

        let exported = export_bundle(&workspace, &data).unwrap();
        assert!(!exported.contains(&token));
        let bundle: TeamAssetsBundle = serde_json::from_str(&exported).unwrap();
        assert_eq!(bundle.assets.len(), 2);
        assert!(bundle
            .assets
            .iter()
            .all(|asset| !asset.content.contains(&token)));

        let target = temp_root("import");
        fs::create_dir_all(&target).unwrap();
        let plan = build_plan(&target, &bundle).unwrap();
        assert!(plan.assets.iter().all(|item| item.status == "added"));
        let applied = apply_bundle(&target, &bundle, &[]).unwrap();
        assert_eq!(applied.written, 2);
        assert_eq!(
            fs::read_to_string(target.join(".zoder/library/skills/demo/SKILL.md")).unwrap(),
            "# Demo\n"
        );
        fs::remove_dir_all(workspace).ok();
        fs::remove_dir_all(data).ok();
        fs::remove_dir_all(target).ok();
    }

    #[test]
    fn conflicts_keep_user_files_until_confirmed_and_back_up_replacements() {
        let workspace = temp_root("conflict");
        fs::create_dir_all(workspace.join(".zoder")).unwrap();
        fs::write(workspace.join(".zoder/command_rules.yaml"), "user file").unwrap();
        let bundle = sample_bundle();
        let plan = build_plan(&workspace, &bundle).unwrap();
        let rules = plan
            .assets
            .iter()
            .find(|item| item.path == "command_rules.yaml")
            .unwrap();
        assert_eq!(rules.status, "conflict");
        let applied = apply_bundle(&workspace, &bundle, &[]).unwrap();
        expect_user_file_kept(&workspace);
        assert_eq!(applied.skipped, 1);
        assert_eq!(applied.written, 1);

        let forced =
            apply_bundle(&workspace, &bundle, &["command_rules.yaml".to_string()]).unwrap();
        assert_eq!(forced.replaced, 1);
        assert_eq!(forced.backed_up, 1);
        let content = fs::read_to_string(workspace.join(".zoder/command_rules.yaml")).unwrap();
        assert!(content.contains("rules:"));
        assert!(workspace.join(".zoder/.team-assets-backup").is_dir());
        fs::remove_dir_all(workspace).ok();
    }

    fn expect_user_file_kept(workspace: &Path) {
        assert_eq!(
            fs::read_to_string(workspace.join(".zoder/command_rules.yaml")).unwrap(),
            "user file"
        );
    }

    #[test]
    fn rejects_bad_versions_paths_sizes_and_checksums() {
        let workspace = temp_root("reject");
        fs::create_dir_all(&workspace).unwrap();
        let mut bundle = sample_bundle();
        let good = write_bundle(&bundle);
        assert!(parse_bundle(&good).is_ok());

        let mut wrong = bundle.clone();
        wrong.version = 9;
        assert!(parse_bundle(&write_bundle(&wrong)).is_err());

        let mut traversal = bundle.clone();
        traversal.assets[0].path = "../outside.yaml".into();
        assert!(parse_bundle(&write_bundle(&traversal)).is_err());

        let mut absolute = bundle.clone();
        absolute.assets[0].path = "C:\\evil.yaml".into();
        assert!(parse_bundle(&write_bundle(&absolute)).is_err());

        let mut unsupported = bundle.clone();
        unsupported.assets[0].path = "secret.txt".into();
        assert!(parse_bundle(&write_bundle(&unsupported)).is_err());

        let mut bad_hash = bundle.clone();
        bad_hash.assets[0].sha256 = "deadbeef".into();
        assert!(parse_bundle(&write_bundle(&bad_hash)).is_err());

        let mut huge = bundle.clone();
        huge.assets[0].content = "x".repeat(MAX_FILE_BYTES + 1);
        assert!(parse_bundle(&write_bundle(&huge)).is_err());

        assert!(parse_bundle("not json").is_err());
        bundle.assets.clear();
        fs::remove_dir_all(workspace).ok();
    }
}
