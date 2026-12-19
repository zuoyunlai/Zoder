//! Zoder Library skill projection (P2 T032/T033/T036).
//!
//! Canonical skills live under `<workspace>/.zoder/library/skills/<name>/SKILL.md`
//! and are projected by copy into verified target roots. Every target keeps a
//! `.zoder-manifest.json` recording the files Zoder wrote and their hashes:
//! updates are plan-first (digest + write-before recheck), backups go to
//! `.zoder/backups/library/`, and only untouched Zoder-owned copies are ever
//! rewritten or removed.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const LIBRARY_SKILLS_DIR: &str = ".zoder/library/skills";
pub const MANIFEST_NAME: &str = ".zoder-manifest.json";
/// Projection targets verified against `docs/compatibility/acp-backends.md`.
/// Only these directories are ever written; adding a backend requires a
/// verified directory entry first.
pub const VERIFIED_TARGETS: [(&str, &str, bool); 2] = [
    (".agents/skills", "shared", false),
    (".claude/skills", "claude-code", true),
];
pub const TARGET_DIRS: [&str; 2] = [VERIFIED_TARGETS[0].0, VERIFIED_TARGETS[1].0];

/// Per-backend/workspace projection binding (P2 T032). `junction` delivery is
/// local-only; a remote host binding must use copy delivery.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectionBinding {
    pub host_id: String,
    pub backend_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// `"copy" | "junction"`.
    pub delivery: String,
    /// `"on" | "off"`.
    pub state: String,
}

pub fn validate_binding(binding: &ProjectionBinding) -> Result<(), String> {
    if !valid_skill_name(&binding.host_id) || !valid_skill_name(&binding.backend_id) {
        return Err("投影绑定的 hostId 或 backendId 不合法".to_string());
    }
    if let Some(workspace) = binding.workspace_id.as_deref() {
        if workspace.trim().is_empty() {
            return Err("投影绑定的 workspaceId 不能为空".to_string());
        }
    }
    if !matches!(binding.delivery.as_str(), "copy" | "junction") {
        return Err("投影方式只能是 copy 或 junction".to_string());
    }
    if !matches!(binding.state.as_str(), "on" | "off") {
        return Err("投影绑定状态只能是 on 或 off".to_string());
    }
    if binding.host_id != "local" && binding.delivery == "junction" {
        return Err("远端 host 只能使用复制投影，不能使用链接".to_string());
    }
    Ok(())
}

fn bindings_path(workspace: &Path) -> PathBuf {
    workspace.join(".zoder/library/bindings.json")
}

pub fn load_bindings(workspace: &Path) -> Result<Vec<ProjectionBinding>, String> {
    let path = bindings_path(workspace);
    let file: Option<BindingsFile> = crate::persist::load_json(
        &path,
        crate::persist::DEFAULT_MAX_BYTES,
        "library-bindings.corrupt-",
    )?;
    Ok(file.map(|file| file.bindings).unwrap_or_default())
}

#[derive(Serialize, Deserialize, Default)]
struct BindingsFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    bindings: Vec<ProjectionBinding>,
}

pub fn set_binding(
    workspace: &Path,
    binding: ProjectionBinding,
) -> Result<Vec<ProjectionBinding>, String> {
    validate_binding(&binding)?;
    let mut bindings = load_bindings(workspace)?;
    if let Some(existing) = bindings.iter_mut().find(|existing| {
        existing.host_id == binding.host_id
            && existing.backend_id == binding.backend_id
            && existing.workspace_id == binding.workspace_id
    }) {
        *existing = binding;
    } else {
        bindings.push(binding);
    }
    let file = BindingsFile {
        version: 1,
        bindings: bindings.clone(),
    };
    let bytes = serde_json::to_vec_pretty(&file).map_err(|error| error.to_string())?;
    if let Some(parent) = bindings_path(workspace).parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    crate::fsutil::atomic_write(&bindings_path(workspace), &bytes)
        .map_err(|error| error.to_string())?;
    Ok(bindings)
}

fn contains_secret_marker(content: &str) -> bool {
    content.contains("${secret:") || content.contains("PRIVATE KEY-----")
}

/// Copies the structural skill content (currently `SKILL.md`) to another
/// location such as a synced remote workspace. The copy carries no secrets:
/// content with secret references or private key blocks is refused rather than
/// silently redacted.
pub fn copy_skill_to_remote(
    workspace: &Path,
    name: &str,
    destination: &Path,
) -> Result<PathBuf, String> {
    if !valid_skill_name(name) {
        return Err("技能名称不合法".to_string());
    }
    let source = canonical_skill_path(workspace, name);
    if has_link_in_chain(
        workspace,
        Path::new(LIBRARY_SKILLS_DIR)
            .join(name)
            .join("SKILL.md")
            .as_path(),
    ) || is_symlink(&source)
    {
        return Err("规范技能路径包含链接，拒绝复制".to_string());
    }
    let bytes = fs::read(&source).map_err(|error| format!("规范技能不存在：{error}"))?;
    let text = String::from_utf8(bytes).map_err(|_| "规范技能不是有效的 UTF-8 文本".to_string())?;
    if contains_secret_marker(&text) {
        return Err("技能内容包含秘密或秘密引用，不能复制到远端".to_string());
    }
    let target = destination
        .join(LIBRARY_SKILLS_DIR)
        .join(name)
        .join("SKILL.md");
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    crate::fsutil::atomic_write(&target, text.as_bytes()).map_err(|error| error.to_string())?;
    Ok(target)
}

pub const MANIFEST_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectionManifest {
    pub version: u32,
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    /// Skill name -> canonical relative directory recorded for Zoder-created
    /// directory links (junction/symlink). Empty for copy projections.
    #[serde(default)]
    pub links: BTreeMap<String, String>,
}

impl Default for ProjectionManifest {
    fn default() -> Self {
        Self {
            version: MANIFEST_VERSION,
            files: BTreeMap::new(),
            links: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PlanAction {
    NoChange,
    WillUpdate,
    WillLink,
    LeftAlone,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanEntry {
    pub target: String,
    pub relative_file: String,
    pub action: PlanAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePlan {
    pub skill: String,
    pub canonical_hash: String,
    pub entries: Vec<PlanEntry>,
    pub digest: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    pub updated: usize,
    pub linked: usize,
    pub fallback_copied: usize,
    pub skipped: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveOutcome {
    pub removed: usize,
    pub retained_modified: usize,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub fn valid_skill_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && !name.contains("..")
}

pub fn canonical_skill_path(workspace: &Path, name: &str) -> PathBuf {
    workspace
        .join(LIBRARY_SKILLS_DIR)
        .join(name)
        .join("SKILL.md")
}

fn manifest_path(workspace: &Path, target: &str) -> PathBuf {
    workspace.join(target).join(MANIFEST_NAME)
}

fn quarantine_corrupt_manifest(path: &Path) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let backup = path.with_file_name(format!(
        "{}.corrupt-{stamp}",
        path.file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| MANIFEST_NAME.to_string())
    ));
    let _ = fs::rename(path, backup);
}

/// Loads a target manifest. A corrupt or unsupported manifest degrades to an
/// empty one after being quarantined next to the original, so existing copies
/// are treated as foreign/Left alone rather than ever being overwritten.
fn load_manifest(path: &Path) -> Result<ProjectionManifest, String> {
    match fs::read(path) {
        Ok(bytes) => {
            if bytes.len() > crate::persist::DEFAULT_MAX_BYTES {
                return Err("技能投影 manifest 过大".to_string());
            }
            let parsed = serde_json::from_slice::<ProjectionManifest>(&bytes)
                .ok()
                .filter(|manifest| manifest.version == MANIFEST_VERSION);
            match parsed {
                Some(manifest) => Ok(manifest),
                None => {
                    quarantine_corrupt_manifest(path);
                    Ok(ProjectionManifest::default())
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(ProjectionManifest::default())
        }
        Err(error) => Err(format!("无法读取技能投影 manifest：{error}")),
    }
}

#[cfg(windows)]
fn is_link_metadata(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_type().is_symlink()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link_metadata(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

/// True when any existing component below `workspace` on `relative` is a
/// symlink or reparse point (Windows junction), which could escape the
/// workspace or redirect a write somewhere the user never pointed at.
fn has_link_in_chain(workspace: &Path, relative: &Path) -> bool {
    let mut current = workspace.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(metadata) if is_link_metadata(&metadata) => return true,
            Ok(_) => {}
            Err(_) => break,
        }
    }
    false
}

fn save_manifest(path: &Path, manifest: &ProjectionManifest) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(manifest).map_err(|error| error.to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    crate::fsutil::atomic_write(path, &bytes).map_err(|error| error.to_string())
}

fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| metadata.file_type().is_symlink())
        .unwrap_or(false)
}

/// Builds the projection plan without writing anything. An untrusted workspace
/// is rejected before any path is inspected for projection.
pub fn plan_update(workspace: &Path, name: &str, trusted: bool) -> Result<UpdatePlan, String> {
    plan_update_with_options(workspace, name, trusted, false)
}

fn is_link_path(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|metadata| is_link_metadata(&metadata))
        .unwrap_or(false)
}

/// Plans a projection update. When `link` is true, directory links
/// (junction/symlink) are planned for new targets; if creating a link fails at
/// apply time the target falls back to a copy. Existing non-link directories
/// and user links are always Left alone.
pub fn plan_update_with_options(
    workspace: &Path,
    name: &str,
    trusted: bool,
    link: bool,
) -> Result<UpdatePlan, String> {
    if !valid_skill_name(name) {
        return Err("技能名称不合法".to_string());
    }
    if !trusted {
        return Err("工作区未受信任，不能投影技能".to_string());
    }
    let canonical = canonical_skill_path(workspace, name);
    let bytes = fs::read(&canonical).map_err(|error| format!("规范技能不存在：{error}"))?;
    let canonical_hash = sha256_hex(&bytes);
    let relative_file = format!("{name}/SKILL.md");
    let mut entries = Vec::new();
    let canonical_rel = format!("{LIBRARY_SKILLS_DIR}/{name}");
    for target in TARGET_DIRS {
        let manifest = load_manifest(&manifest_path(workspace, target))?;
        if link {
            let target_dir = workspace.join(target).join(name);
            let (action, reason) = match fs::symlink_metadata(&target_dir) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    (PlanAction::WillLink, None)
                }
                Err(_) => (PlanAction::LeftAlone, Some("无法读取目标目录".to_string())),
                Ok(metadata) => {
                    if is_link_metadata(&metadata)
                        && manifest.links.get(name).map(String::as_str)
                            == Some(canonical_rel.as_str())
                    {
                        (PlanAction::NoChange, None)
                    } else if is_link_metadata(&metadata) {
                        (
                            PlanAction::LeftAlone,
                            Some("目标路径是用户创建的链接，未由 Zoder 管理".to_string()),
                        )
                    } else {
                        (
                            PlanAction::LeftAlone,
                            Some("目标位置已有同名文件夹，保持原样".to_string()),
                        )
                    }
                }
            };
            entries.push(PlanEntry {
                target: target.to_string(),
                relative_file: name.to_string(),
                action,
                reason,
            });
            continue;
        }
        let target_file = workspace.join(target).join(&relative_file);
        let relative_path = Path::new(target).join(&relative_file);
        let (action, reason) =
            if is_symlink(&target_file) || has_link_in_chain(workspace, &relative_path) {
                (
                    PlanAction::LeftAlone,
                    Some("目标路径是符号链接".to_string()),
                )
            } else {
                match fs::read(&target_file) {
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        (PlanAction::WillUpdate, None)
                    }
                    Err(_) => (PlanAction::LeftAlone, Some("无法读取目标文件".to_string())),
                    Ok(current) => {
                        let current_hash = sha256_hex(&current);
                        if current_hash == canonical_hash {
                            (PlanAction::NoChange, None)
                        } else if manifest.files.get(&relative_file) == Some(&current_hash) {
                            // The copy is still exactly what Zoder wrote last time:
                            // untouched and safe to refresh.
                            (PlanAction::WillUpdate, None)
                        } else {
                            (
                                PlanAction::LeftAlone,
                                Some("用户修改过该副本或该文件不是 Zoder 写入的".to_string()),
                            )
                        }
                    }
                }
            };
        entries.push(PlanEntry {
            target: target.to_string(),
            relative_file: relative_file.clone(),
            action,
            reason,
        });
    }
    let material = serde_json::to_vec(&(name, &canonical_hash, &entries))
        .map_err(|error| error.to_string())?;
    let digest = sha256_hex(&material);
    Ok(UpdatePlan {
        skill: name.to_string(),
        canonical_hash,
        entries,
        digest,
    })
}

fn backup_root(workspace: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    workspace
        .join(".zoder/backups/library")
        .join(stamp.to_string())
}

/// Recomputes the plan and refuses to write anything when it no longer matches
/// `expected_digest` (the user reviewed a different plan), otherwise applies it.
pub fn apply_plan(
    workspace: &Path,
    name: &str,
    expected_digest: &str,
    trusted: bool,
) -> Result<ApplyOutcome, String> {
    apply_plan_with_options(workspace, name, expected_digest, trusted, false)
}

fn canonical_inside(workspace: &Path, path: &Path) -> bool {
    let Ok(root) = fs::canonicalize(workspace) else {
        return false;
    };
    let Ok(resolved) = fs::canonicalize(path) else {
        return false;
    };
    resolved.starts_with(root)
}

#[cfg(windows)]
fn create_dir_link(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_dir(source, destination)
}

#[cfg(not(windows))]
fn create_dir_link(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(source, destination)
}

pub fn apply_plan_with_options(
    workspace: &Path,
    name: &str,
    expected_digest: &str,
    trusted: bool,
    link: bool,
) -> Result<ApplyOutcome, String> {
    let plan = plan_update_with_options(workspace, name, trusted, link)?;
    if plan.digest != expected_digest {
        return Err("Changed since you reviewed it".to_string());
    }
    let canonical = fs::read(canonical_skill_path(workspace, name))
        .map_err(|error| format!("规范技能不存在：{error}"))?;
    let mut updated = 0;
    let mut linked = 0;
    let mut fallback_copied = 0;
    let mut skipped = 0;
    let canonical_rel = format!("{LIBRARY_SKILLS_DIR}/{name}");
    for entry in &plan.entries {
        match entry.action {
            PlanAction::WillLink => {
                let target_dir = workspace.join(&entry.target).join(name);
                let canonical_dir = workspace.join(LIBRARY_SKILLS_DIR).join(name);
                let manifest_file = manifest_path(workspace, &entry.target);
                let mut manifest = load_manifest(&manifest_file)?;
                let link_ok = if let Some(parent) = target_dir.parent() {
                    fs::create_dir_all(parent).is_ok()
                        && canonical_inside(workspace, &canonical_dir)
                        && canonical_inside(workspace, parent)
                        && create_dir_link(&canonical_dir, &target_dir).is_ok()
                        && canonical_inside(workspace, &target_dir)
                } else {
                    false
                };
                if link_ok {
                    manifest.version = MANIFEST_VERSION;
                    manifest
                        .links
                        .insert(name.to_string(), canonical_rel.clone());
                    manifest
                        .files
                        .retain(|key, _| !key.starts_with(&format!("{name}/")));
                    save_manifest(&manifest_file, &manifest)?;
                    linked += 1;
                    continue;
                }
                // Junction creation unavailable (e.g. missing privilege): fall
                // back to the default copy projection.
                let target_file = workspace
                    .join(&entry.target)
                    .join(format!("{name}/SKILL.md"));
                if let Some(parent) = target_file.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                crate::fsutil::atomic_write(&target_file, &canonical)
                    .map_err(|error| format!("无法写入技能投影：{error}"))?;
                manifest.links.remove(name);
                manifest.version = MANIFEST_VERSION;
                manifest
                    .files
                    .insert(format!("{name}/SKILL.md"), plan.canonical_hash.clone());
                save_manifest(&manifest_file, &manifest)?;
                fallback_copied += 1;
            }
            PlanAction::WillUpdate => {
                let target_file = workspace.join(&entry.target).join(&entry.relative_file);
                let manifest_file = manifest_path(workspace, &entry.target);
                let mut manifest = load_manifest(&manifest_file)?;
                if target_file.exists() && !is_symlink(&target_file) {
                    let backup = backup_root(workspace)
                        .join(&entry.target)
                        .join(&entry.relative_file);
                    if let Some(parent) = backup.parent() {
                        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                    }
                    fs::copy(&target_file, &backup).map_err(|error| error.to_string())?;
                }
                if let Some(parent) = target_file.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                crate::fsutil::atomic_write(&target_file, &canonical)
                    .map_err(|error| format!("无法写入技能投影：{error}"))?;
                manifest.version = MANIFEST_VERSION;
                manifest
                    .files
                    .insert(entry.relative_file.clone(), plan.canonical_hash.clone());
                save_manifest(&manifest_file, &manifest)?;
                updated += 1;
            }
            PlanAction::NoChange | PlanAction::LeftAlone => skipped += 1,
        }
    }
    Ok(ApplyOutcome {
        updated,
        linked,
        fallback_copied,
        skipped,
    })
}

/// Removes only files recorded in the manifest whose current hash still
/// matches what Zoder wrote. Foreign or user-modified copies (and directories)
/// are left alone and counted.
pub fn remove_skill(workspace: &Path, name: &str) -> Result<RemoveOutcome, String> {
    if !valid_skill_name(name) {
        return Err("技能名称不合法".to_string());
    }
    let relative_file = format!("{name}/SKILL.md");
    let mut removed = 0;
    let mut retained_modified = 0;
    for target in TARGET_DIRS {
        let manifest_file = manifest_path(workspace, target);
        let mut manifest = load_manifest(&manifest_file)?;
        let target_dir = workspace.join(target).join(name);
        if let Some(recorded_dir) = manifest.links.get(name).cloned() {
            let expected = format!("{LIBRARY_SKILLS_DIR}/{name}");
            let inside = target_dir
                .parent()
                .map(|parent| canonical_inside(workspace, parent))
                .unwrap_or(false);
            if recorded_dir == expected && is_link_path(&target_dir) && inside {
                let _ = fs::remove_dir(&target_dir);
                if fs::symlink_metadata(&target_dir).is_err() {
                    manifest.links.remove(name);
                    save_manifest(&manifest_file, &manifest)?;
                    removed += 1;
                } else {
                    retained_modified += 1;
                }
            } else if fs::symlink_metadata(&target_dir).is_ok() {
                retained_modified += 1;
            }
            continue;
        }
        let Some(recorded) = manifest.files.get(&relative_file).cloned() else {
            continue;
        };
        let target_file = workspace.join(target).join(&relative_file);
        let untouched = fs::read(&target_file)
            .ok()
            .map(|bytes| sha256_hex(&bytes) == recorded)
            .unwrap_or(false);
        if untouched
            && !is_symlink(&target_file)
            && !has_link_in_chain(workspace, &Path::new(target).join(&relative_file))
        {
            fs::remove_file(&target_file).map_err(|error| error.to_string())?;
            manifest.files.remove(&relative_file);
            save_manifest(&manifest_file, &manifest)?;
            removed += 1;
        } else if target_file.exists() {
            retained_modified += 1;
        }
    }
    Ok(RemoveOutcome {
        removed,
        retained_modified,
    })
}

pub fn list_skills(workspace: &Path) -> Vec<String> {
    let root = workspace.join(LIBRARY_SKILLS_DIR);
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            (valid_skill_name(&name) && entry.path().join("SKILL.md").is_file()).then_some(name)
        })
        .collect();
    names.sort();
    names
}

#[allow(dead_code)]
pub const ZODER_STUB_SKILL: &str = "zoder-guide";

/// Stub skill content generated from the same guide as the `zoder_guide` MCP
/// tool, so the version always matches.
#[allow(dead_code)]
pub fn zoder_stub_markdown() -> String {
    format!(
        "---\nname: {ZODER_STUB_SKILL}\ndescription: Zoder shared capabilities (v{})\n---\n\n{}\n",
        crate::zoder_mcp::GUIDE_VERSION,
        crate::zoder_mcp::guide().markdown
    )
}

#[allow(dead_code)]
fn stub_target_for_backend(backend: &str) -> Option<&'static str> {
    match backend {
        "claude" | "claude-code" => Some(".claude/skills"),
        "bundled" | "goose" => Some(".agents/skills"),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct StubOutcome {
    pub projected: usize,
    pub removed: usize,
    pub retained_modified: usize,
}

/// Projects the Zoder capability stub only into targets of backends granted
/// the Zoder MCP server (claude -> `.claude/skills`, bundled/goose ->
/// `.agents/skills`), and removes it when the grant is revoked. Like normal
/// projections, only untouched Zoder-owned copies are ever replaced/removed.
#[allow(dead_code)]
pub fn sync_zoder_stub(
    workspace: &Path,
    granted_backends: &[String],
    trusted: bool,
) -> Result<StubOutcome, String> {
    if !trusted {
        return Err("工作区未受信任，不能投影技能".to_string());
    }
    let granted: std::collections::BTreeSet<&str> = granted_backends
        .iter()
        .filter_map(|backend| stub_target_for_backend(backend))
        .collect();
    let content = zoder_stub_markdown();
    let content_hash = sha256_hex(content.as_bytes());
    let relative_file = format!("{ZODER_STUB_SKILL}/SKILL.md");
    let mut projected = 0;
    let mut removed = 0;
    let mut retained_modified = 0;
    for target in TARGET_DIRS {
        let manifest_file = manifest_path(workspace, target);
        let mut manifest = load_manifest(&manifest_file)?;
        let target_file = workspace.join(target).join(&relative_file);
        let should_project = granted.contains(target);
        let recorded = manifest.files.get(&relative_file).cloned();
        if should_project {
            if is_symlink(&target_file)
                || has_link_in_chain(workspace, &Path::new(target).join(&relative_file))
            {
                continue;
            }
            let unchanged_owned = match fs::read(&target_file) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Ok(current) => {
                    let current_hash = sha256_hex(&current);
                    current_hash == content_hash
                        || recorded.as_deref() == Some(current_hash.as_str())
                }
                Err(_) => false,
            };
            if !unchanged_owned {
                continue;
            }
            if let Some(parent) = target_file.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            crate::fsutil::atomic_write(&target_file, content.as_bytes())
                .map_err(|error| error.to_string())?;
            manifest
                .files
                .insert(relative_file.clone(), content_hash.clone());
            save_manifest(&manifest_file, &manifest)?;
            projected += 1;
        } else if let Some(recorded_hash) = recorded {
            let untouched = fs::read(&target_file)
                .ok()
                .map(|bytes| sha256_hex(&bytes) == recorded_hash)
                .unwrap_or(false);
            if untouched && !is_symlink(&target_file) {
                fs::remove_file(&target_file).map_err(|error| error.to_string())?;
                manifest.files.remove(&relative_file);
                save_manifest(&manifest_file, &manifest)?;
                removed += 1;
            } else if target_file.exists() {
                retained_modified += 1;
            }
        }
    }
    Ok(StubOutcome {
        projected,
        removed,
        retained_modified,
    })
}

fn workspace_trusted(state: &crate::goose::BackendState, workspace: &str) -> bool {
    matches!(
        crate::workspace_trust::status(&state.home, workspace),
        Ok(Some(crate::workspace_trust::TrustValue::Trusted))
    )
}

#[tauri::command]
pub fn library_list(
    workspace: String,
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<Vec<String>, String> {
    let _ = state;
    Ok(list_skills(Path::new(&workspace)))
}

#[tauri::command]
pub fn library_plan(
    workspace: String,
    skill: String,
    junction: Option<bool>,
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<UpdatePlan, String> {
    let trusted = workspace_trusted(&state, &workspace);
    if junction.unwrap_or(false) {
        plan_update_with_options(Path::new(&workspace), &skill, trusted, true)
    } else {
        plan_update(Path::new(&workspace), &skill, trusted)
    }
}

#[tauri::command]
pub fn library_apply(
    workspace: String,
    skill: String,
    digest: String,
    junction: Option<bool>,
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<ApplyOutcome, String> {
    let trusted = workspace_trusted(&state, &workspace);
    if junction.unwrap_or(false) {
        apply_plan_with_options(Path::new(&workspace), &skill, &digest, trusted, true)
    } else {
        apply_plan(Path::new(&workspace), &skill, &digest, trusted)
    }
}

#[tauri::command]
pub fn library_remove(workspace: String, skill: String) -> Result<RemoveOutcome, String> {
    remove_skill(Path::new(&workspace), &skill)
}

#[tauri::command]
pub fn library_bindings_list(workspace: String) -> Result<Vec<ProjectionBinding>, String> {
    load_bindings(Path::new(&workspace))
}

#[tauri::command]
pub fn library_binding_set(
    workspace: String,
    binding: ProjectionBinding,
) -> Result<Vec<ProjectionBinding>, String> {
    set_binding(Path::new(&workspace), binding)
}

#[tauri::command]
pub fn library_copy_remote(
    workspace: String,
    skill: String,
    destination: String,
) -> Result<String, String> {
    copy_skill_to_remote(Path::new(&workspace), &skill, Path::new(&destination))
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_workspace(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-library-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(canonical_skill_path(&root, "demo").parent().unwrap()).unwrap();
        fs::write(canonical_skill_path(&root, "demo"), "first version").unwrap();
        root
    }

    #[test]
    fn plan_apply_no_change_update_backup_and_digest_mismatch() {
        let root = temp_workspace("plan");
        let plan = plan_update(&root, "demo", true).unwrap();
        assert_eq!(plan.entries.len(), 2);
        assert!(plan
            .entries
            .iter()
            .all(|entry| entry.action == PlanAction::WillUpdate));
        assert!(apply_plan(&root, "demo", "wrong", true).is_err());

        let outcome = apply_plan(&root, "demo", &plan.digest, true).unwrap();
        assert_eq!(outcome.updated, 2);
        for target in TARGET_DIRS {
            let target_file = root.join(target).join("demo/SKILL.md");
            assert_eq!(fs::read_to_string(&target_file).unwrap(), "first version");
            let manifest = load_manifest(&manifest_path(&root, target)).unwrap();
            assert!(manifest.files.contains_key("demo/SKILL.md"));
        }
        let again = plan_update(&root, "demo", true).unwrap();
        assert!(again
            .entries
            .iter()
            .all(|entry| entry.action == PlanAction::NoChange));

        // Updating the canonical skill refreshes untouched copies, backs them up.
        fs::write(canonical_skill_path(&root, "demo"), "second version").unwrap();
        let update = plan_update(&root, "demo", true).unwrap();
        assert!(update
            .entries
            .iter()
            .all(|entry| entry.action == PlanAction::WillUpdate));
        let outcome = apply_plan(&root, "demo", &update.digest, true).unwrap();
        assert_eq!(outcome.updated, 2);
        assert_eq!(
            fs::read_to_string(root.join(".agents/skills/demo/SKILL.md")).unwrap(),
            "second version"
        );
        let backups = fs::read_dir(root.join(".zoder/backups/library"))
            .unwrap()
            .flatten()
            .flat_map(|entry| {
                entry
                    .path()
                    .join(".agents/skills/demo/SKILL.md")
                    .exists()
                    .then_some(entry)
            })
            .count();
        assert_eq!(backups, 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn user_modified_or_foreign_copies_are_left_alone_and_kept_on_remove() {
        let root = temp_workspace("left-alone");
        let plan = plan_update(&root, "demo", true).unwrap();
        apply_plan(&root, "demo", &plan.digest, true).unwrap();
        let foreign = root.join(".claude/skills/demo/SKILL.md");
        fs::write(&foreign, "my own edit").unwrap();

        // Canonical change: untouched .agents copy updates, edited .claude copy stays.
        fs::write(canonical_skill_path(&root, "demo"), "v2").unwrap();
        let update = plan_update(&root, "demo", true).unwrap();
        let claude = update
            .entries
            .iter()
            .find(|entry| entry.target == ".claude/skills")
            .unwrap();
        assert_eq!(claude.action, PlanAction::LeftAlone);
        apply_plan(&root, "demo", &update.digest, true).unwrap();
        assert_eq!(fs::read_to_string(&foreign).unwrap(), "my own edit");

        // Remove deletes the untouched copy and keeps the modified one.
        let outcome = remove_skill(&root, "demo").unwrap();
        assert_eq!(outcome.removed, 1);
        assert_eq!(outcome.retained_modified, 1);
        assert!(!root.join(".agents/skills/demo/SKILL.md").exists());
        assert_eq!(fs::read_to_string(&foreign).unwrap(), "my own edit");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn zoder_stub_matches_guide_version_and_follows_mcp_grant() {
        let root = temp_workspace("stub");
        let markdown = zoder_stub_markdown();
        assert!(markdown.contains(crate::zoder_mcp::GUIDE_VERSION));
        assert!(markdown.contains("zoder_guide"));

        let outcome = sync_zoder_stub(&root, &["claude".to_string()], true).unwrap();
        assert_eq!(outcome.projected, 1);
        let claude_stub = root.join(".claude/skills/zoder-guide/SKILL.md");
        assert!(claude_stub.exists());
        assert!(!root.join(".agents/skills/zoder-guide/SKILL.md").exists());

        // Granting bundled adds the agents copy; revoking claude removes its copy.
        let outcome = sync_zoder_stub(&root, &["bundled".to_string()], true).unwrap();
        assert_eq!(outcome.projected, 1);
        assert_eq!(outcome.removed, 1);
        assert!(!claude_stub.exists());
        assert!(root.join(".agents/skills/zoder-guide/SKILL.md").exists());

        // A user-modified stub is kept after revocation.
        let agents_stub = root.join(".agents/skills/zoder-guide/SKILL.md");
        fs::write(&agents_stub, "edited by user").unwrap();
        let outcome = sync_zoder_stub(&root, &[], true).unwrap();
        assert_eq!(outcome.removed, 0);
        assert_eq!(outcome.retained_modified, 1);
        assert_eq!(fs::read_to_string(&agents_stub).unwrap(), "edited by user");
        assert!(sync_zoder_stub(&root, &["claude".to_string()], false).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn untrusted_workspace_is_refused_and_invalid_names_are_rejected() {
        let root = temp_workspace("trust");
        assert!(plan_update(&root, "demo", false).is_err());
        assert!(plan_update(&root, "../escape", true).is_err());
        assert!(plan_update(&root, "missing", true).is_err());
        assert_eq!(list_skills(&root), vec!["demo".to_string()]);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn corrupt_manifest_degrades_and_foreign_same_name_files_are_not_overwritten() {
        let root = temp_workspace("corrupt");
        let target_dir = root.join(".agents/skills");
        fs::create_dir_all(target_dir.join("demo")).unwrap();
        fs::write(target_dir.join("demo/SKILL.md"), "user file").unwrap();
        fs::write(target_dir.join(MANIFEST_NAME), "{ not json").unwrap();
        let plan = plan_update(&root, "demo", true).unwrap();
        let agents = plan
            .entries
            .iter()
            .find(|entry| entry.target == ".agents/skills")
            .unwrap();
        assert_eq!(agents.action, PlanAction::LeftAlone);
        let quarantined = fs::read_dir(&target_dir)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"));
        assert!(quarantined);
        apply_plan(&root, "demo", &plan.digest, true).unwrap();
        assert_eq!(
            fs::read_to_string(target_dir.join("demo/SKILL.md")).unwrap(),
            "user file"
        );
        fs::remove_dir_all(root).ok();
    }

    #[cfg(windows)]
    #[test]
    fn junction_in_target_chain_is_left_alone() {
        use std::os::windows::fs::symlink_dir;
        let root = temp_workspace("junction");
        let outside = std::env::temp_dir().join(format!(
            "zoder-library-outside-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(outside.join("demo")).unwrap();
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        if symlink_dir(&outside, root.join(".agents/skills/demo")).is_err() {
            // Creating junctions may require privilege on some runners;
            // containment still holds via has_link_in_chain unit coverage.
            fs::remove_dir_all(&root).ok();
            fs::remove_dir_all(&outside).ok();
            return;
        }
        let plan = plan_update(&root, "demo", true).unwrap();
        let agents = plan
            .entries
            .iter()
            .find(|entry| entry.target == ".agents/skills")
            .unwrap();
        assert_eq!(agents.action, PlanAction::LeftAlone);
        apply_plan(&root, "demo", &plan.digest, true).unwrap();
        assert!(!outside.join("demo/SKILL.md").exists());
        fs::remove_dir_all(&root).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn junction_mode_plans_will_link_records_manifest_and_falls_back_to_copy() {
        let root = temp_workspace("link");
        let plan = plan_update_with_options(&root, "demo", true, true).unwrap();
        assert!(plan
            .entries
            .iter()
            .all(|entry| entry.action == PlanAction::WillLink));
        let outcome = apply_plan_with_options(&root, "demo", &plan.digest, true, true).unwrap();
        assert_eq!(outcome.linked + outcome.fallback_copied, 2);
        for target in TARGET_DIRS {
            let manifest = load_manifest(&manifest_path(&root, target)).unwrap();
            if outcome.linked > 0 {
                assert!(
                    manifest.links.contains_key("demo")
                        || manifest.files.contains_key("demo/SKILL.md")
                );
            }
            assert_eq!(
                fs::read_to_string(root.join(target).join("demo/SKILL.md")).unwrap(),
                "first version"
            );
        }
        if outcome.linked > 0 {
            let again = plan_update_with_options(&root, "demo", true, true).unwrap();
            assert!(again
                .entries
                .iter()
                .all(|entry| entry.action == PlanAction::NoChange
                    || entry.action == PlanAction::LeftAlone));
            let removed = remove_skill(&root, "demo").unwrap();
            assert_eq!(removed.removed, outcome.linked);
        }
        let foreign_root = temp_workspace("link-foreign");
        fs::create_dir_all(foreign_root.join(".agents/skills/demo")).unwrap();
        fs::write(foreign_root.join(".agents/skills/demo/user.txt"), "user").unwrap();
        let plan = plan_update_with_options(&foreign_root, "demo", true, true).unwrap();
        let agents = plan
            .entries
            .iter()
            .find(|entry| entry.target == ".agents/skills")
            .unwrap();
        assert_eq!(agents.action, PlanAction::LeftAlone);
        apply_plan_with_options(&foreign_root, "demo", &plan.digest, true, true).unwrap();
        assert_eq!(
            fs::read_to_string(foreign_root.join(".agents/skills/demo/user.txt")).unwrap(),
            "user"
        );
        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(foreign_root).ok();
    }

    #[test]
    fn bindings_validate_host_and_remote_copy_refuses_secrets() {
        let root = temp_workspace("binding");
        let binding = ProjectionBinding {
            host_id: "local".to_string(),
            backend_id: "claude-code".to_string(),
            workspace_id: Some("C:\\work".to_string()),
            delivery: "junction".to_string(),
            state: "on".to_string(),
        };
        validate_binding(&binding).unwrap();
        let remote_junction = ProjectionBinding {
            host_id: "remote-box".to_string(),
            delivery: "junction".to_string(),
            ..binding.clone()
        };
        assert!(validate_binding(&remote_junction).is_err());
        let remote_copy = ProjectionBinding {
            host_id: "remote-box".to_string(),
            delivery: "copy".to_string(),
            ..binding.clone()
        };
        validate_binding(&remote_copy).unwrap();
        let saved = set_binding(&root, binding.clone()).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(load_bindings(&root).unwrap(), vec![binding]);

        let destination = std::env::temp_dir().join(format!(
            "zoder-library-remote-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let copied = copy_skill_to_remote(&root, "demo", &destination).unwrap();
        assert_eq!(fs::read_to_string(copied).unwrap(), "first version");
        fs::write(
            canonical_skill_path(&root, "demo"),
            "token=${secret:API_KEY}",
        )
        .unwrap();
        assert!(copy_skill_to_remote(&root, "demo", &destination).is_err());
        fs::remove_dir_all(root).ok();
        fs::remove_dir_all(destination).ok();
    }
}
