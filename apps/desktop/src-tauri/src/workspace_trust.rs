use crate::goose::BackendState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

const REGISTRY_VERSION: u32 = 1;
const REGISTRY_FILE: &str = "workspace-trust.json";
const MAX_REGISTRY_BYTES: usize = 1024 * 1024;

/// Mutations read the whole registry and write it back, so serialize them
/// within this process.
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrustValue {
    Trusted,
    Untrusted,
}

#[derive(Debug, Clone, Serialize)]
pub struct TrustEntry {
    pub path: String,
    pub trust: TrustValue,
}

#[derive(Serialize, Deserialize)]
struct Registry {
    version: u32,
    #[serde(default)]
    workspaces: BTreeMap<String, TrustValue>,
}

/// The registry lives beside the goose home, under the app data root, so no
/// file inside a workspace can change it.
pub fn trust_path(goose_home: &Path) -> PathBuf {
    goose_home
        .parent()
        .unwrap_or(goose_home)
        .join(REGISTRY_FILE)
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Canonical form used as the registry key: absolute, no verbatim prefix, no
/// trailing separators (except roots), lowercase on Windows. Falls back to a
/// lexical absolute path when the target cannot be canonicalized (offline UNC,
/// deleted directory, subst drive).
pub fn normalize_key(path: &Path) -> String {
    let absolute = path.canonicalize().unwrap_or_else(|_| {
        std::path::absolute(path)
            .map(|absolute| lexical_normalize(&absolute))
            .unwrap_or_else(|_| lexical_normalize(path))
    });
    let trimmed: PathBuf = strip_verbatim_prefix(&absolute).components().collect();
    let text = trimmed.to_string_lossy().into_owned();
    #[cfg(windows)]
    let text = text.to_lowercase();
    text
}

/// Resolves `.` and `..` without touching the filesystem, so a path that
/// only lexically starts with a trusted root cannot borrow its trust.
fn lexical_normalize(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut parts: Vec<Component> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(parts.last(), Some(Component::Normal(_))) {
                    parts.pop();
                }
            }
            other => parts.push(other),
        }
    }
    parts.iter().collect()
}

enum RegistryRead {
    Missing,
    Entries(BTreeMap<String, TrustValue>),
    Corrupt,
}

fn read_registry(path: &Path) -> io::Result<RegistryRead> {
    let bytes = match crate::fsutil::read_capped(path, MAX_REGISTRY_BYTES) {
        Ok(crate::fsutil::CappedRead::Missing) => return Ok(RegistryRead::Missing),
        Ok(crate::fsutil::CappedRead::TooLarge) => return Ok(RegistryRead::Corrupt),
        Ok(crate::fsutil::CappedRead::Loaded(bytes)) => bytes,
        Err(error) => return Err(error),
    };
    let Ok(text) = String::from_utf8(bytes) else {
        return Ok(RegistryRead::Corrupt);
    };
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    match serde_json::from_str::<Registry>(text) {
        Ok(registry) if registry.version == REGISTRY_VERSION => {
            Ok(RegistryRead::Entries(registry.workspaces))
        }
        _ => Ok(RegistryRead::Corrupt),
    }
}

pub fn status(goose_home: &Path, workspace: &str) -> Result<Option<TrustValue>, String> {
    Ok(matching_entry(goose_home, workspace).map(|(_, trust)| trust))
}

/// The single trust predicate for host-side entries that load or execute
/// workspace-controlled content. Missing, corrupt or oversized registries fall
/// back to untrusted (fail closed).
pub fn is_trusted(goose_home: &Path, workspace: &str) -> bool {
    matches!(status(goose_home, workspace), Ok(Some(TrustValue::Trusted)))
}

/// Fail-closed gate for trust-controlled entries. Callers must invoke this
/// before any filesystem, process or network side effect.
pub fn require_trusted(goose_home: &Path, workspace: &str, action: &str) -> Result<(), String> {
    if is_trusted(goose_home, workspace) {
        Ok(())
    } else {
        Err(format!("工作区未被信任，拒绝{action}"))
    }
}

fn backup_corrupt(goose_home: &Path, registry: &Path) -> Result<(), String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    // Keep the backup inside the goose home so it never shadows the live
    // registry file in the data root.
    let backup = goose_home.join(format!("{REGISTRY_FILE}.corrupt-{stamp}"));
    crate::fsutil::backup_corrupt(registry, &backup)
        .map_err(|error| format!("无法备份损坏的信任配置：{error}"))
}

pub fn set(goose_home: &Path, workspace: &str, trusted: bool) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = trust_path(goose_home);
    let mut entries = match read_registry(&path).map_err(|error| error.to_string())? {
        RegistryRead::Entries(entries) => entries,
        RegistryRead::Missing => BTreeMap::new(),
        RegistryRead::Corrupt => {
            crate::log_warn!(
                "workspace-trust",
                "registry {} is corrupt or has an unknown version; rewriting it",
                path.display()
            );
            backup_corrupt(goose_home, &path)?;
            BTreeMap::new()
        }
    };
    entries.insert(
        normalize_key(Path::new(workspace)),
        if trusted {
            TrustValue::Trusted
        } else {
            TrustValue::Untrusted
        },
    );
    let registry = Registry {
        version: REGISTRY_VERSION,
        workspaces: entries,
    };
    let json = serde_json::to_vec_pretty(&registry).map_err(|error| error.to_string())?;
    if json.len() > MAX_REGISTRY_BYTES {
        return Err("工作区信任配置超过 1 MiB".to_string());
    }
    crate::fsutil::atomic_write(&path, &json).map_err(|error| error.to_string())
}

pub fn list(goose_home: &Path) -> Result<Vec<TrustEntry>, String> {
    let path = trust_path(goose_home);
    let entries = match read_registry(&path) {
        Ok(RegistryRead::Entries(entries)) => entries,
        Ok(RegistryRead::Missing) => return Ok(Vec::new()),
        Ok(RegistryRead::Corrupt) => {
            crate::log_warn!(
                "workspace-trust",
                "ignoring corrupt registry {}",
                path.display()
            );
            return Ok(Vec::new());
        }
        Err(error) => {
            crate::log_warn!(
                "workspace-trust",
                "failed to read registry {}: {error}",
                path.display()
            );
            return Ok(Vec::new());
        }
    };
    let mut entries: Vec<TrustEntry> = entries
        .into_iter()
        .map(|(path, trust)| TrustEntry { path, trust })
        .collect();
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(entries)
}

/// The longest registry entry whose normalized path covers `workspace`.
/// Untrusted entries cover descendants too; an explicit child entry wins over
/// its parent.
fn matching_entry(goose_home: &Path, workspace: &str) -> Option<(String, TrustValue)> {
    let path = trust_path(goose_home);
    let entries = match read_registry(&path) {
        Ok(RegistryRead::Entries(entries)) => entries,
        Ok(RegistryRead::Missing) => return None,
        Ok(RegistryRead::Corrupt) => {
            crate::log_warn!(
                "workspace-trust",
                "ignoring corrupt registry {}",
                path.display()
            );
            return None;
        }
        Err(error) => {
            crate::log_warn!(
                "workspace-trust",
                "failed to read registry {}: {error}",
                path.display()
            );
            return None;
        }
    };
    let workspace_key = normalize_key(Path::new(workspace));
    let workspace_path = Path::new(&workspace_key);
    let mut best: Option<(&String, &TrustValue)> = None;
    for (key, trust) in &entries {
        let key_path = Path::new(key);
        if !workspace_path.starts_with(key_path) {
            continue;
        }
        let longer = best.is_none_or(|(current, _)| {
            let key_components = key_path.components().count();
            let current_components = Path::new(current).components().count();
            key_components > current_components
                || (key_components == current_components && key.len() > current.len())
        });
        if longer {
            best = Some((key, trust));
        }
    }
    best.map(|(key, trust)| (key.clone(), *trust))
}

/// The longest trusted root that covers `workspace`, if any.
// Part of the registry API; no command consumes it yet.
#[allow(dead_code)]
pub fn matching_root(goose_home: &Path, workspace: &str) -> Option<PathBuf> {
    matching_entry(goose_home, workspace)
        .filter(|(_, trust)| *trust == TrustValue::Trusted)
        .map(|(root, _)| PathBuf::from(root))
}

/// The registry is local filesystem state (TECH.md:159: remote trust must not
/// reuse this registry), so all three commands run behind the local-scope guard.
/// `normalize_key` canonicalizes with a local fallback, so a POSIX remote path
/// handed to it becomes a *local* root that `matching_root` then trusts forever
/// (`/home/u/p` becomes `C:\home\u\p` on Windows). The bodies take `&BackendState`
/// rather than `tauri::State` so a unit test can hold both halves of the scope.
#[tauri::command]
pub fn workspace_trust_status(
    state: tauri::State<'_, BackendState>,
    workspace: String,
) -> Result<Option<String>, String> {
    trust_status(&state, &workspace)
}

fn trust_status(state: &BackendState, workspace: &str) -> Result<Option<String>, String> {
    crate::workspace_scope::require_local_scope(state)?;
    status(&state.home, workspace).map(|value| {
        value.map(|value| match value {
            TrustValue::Trusted => "trusted".to_string(),
            TrustValue::Untrusted => "untrusted".to_string(),
        })
    })
}

#[tauri::command]
pub fn set_workspace_trust(
    state: tauri::State<'_, BackendState>,
    workspace: String,
    trusted: bool,
) -> Result<(), String> {
    set_trust(&state, &workspace, trusted)
}

fn set_trust(state: &BackendState, workspace: &str, trusted: bool) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(state)?;
    set(&state.home, workspace, trusted)
}

#[tauri::command]
pub fn list_workspace_trust(
    state: tauri::State<'_, BackendState>,
) -> Result<Vec<TrustEntry>, String> {
    list_trust(&state)
}

fn list_trust(state: &BackendState) -> Result<Vec<TrustEntry>, String> {
    crate::workspace_scope::require_local_scope(state)?;
    list(&state.home)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};

    /// Returns a per-test goose home with a unique data root as its parent, so
    /// `trust_path` lands inside the per-test tree. The whole tree is removed
    /// when the guard drops.
    struct TempHome {
        root: PathBuf,
        home: PathBuf,
    }

    impl std::ops::Deref for TempHome {
        type Target = Path;

        fn deref(&self) -> &Path {
            &self.home
        }
    }

    impl AsRef<Path> for TempHome {
        fn as_ref(&self) -> &Path {
            &self.home
        }
    }

    impl Drop for TempHome {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn tempdir() -> TempHome {
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let root = std::env::temp_dir().join(format!(
            "zoder-workspace-trust-{}-{}-{sequence}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let home = root.join("goose-home");
        fs::create_dir_all(&home).unwrap();
        TempHome { root, home }
    }

    #[test]
    fn missing_registry_is_unset() {
        let dir = tempdir();
        assert_eq!(status(&dir, r"C:\work\demo").unwrap(), None);
    }

    #[test]
    fn refuses_to_write_a_registry_over_the_cap() {
        let dir = tempdir();
        let huge = "a".repeat(MAX_REGISTRY_BYTES + 1);
        assert!(set(&dir, &huge, true).is_err());
        assert!(!trust_path(&dir).exists());
    }

    #[test]
    fn oversized_registry_is_treated_as_corrupt() {
        let dir = tempdir();
        fs::write(trust_path(&dir), vec![b' '; MAX_REGISTRY_BYTES + 1]).unwrap();
        assert!(matches!(
            read_registry(&trust_path(&dir)).unwrap(),
            RegistryRead::Corrupt
        ));
    }

    #[test]
    fn set_and_read_trusted_and_untrusted() {
        let dir = tempdir();
        set(&dir, r"C:\work\demo", true).unwrap();
        assert_eq!(
            status(&dir, r"c:\WORK\demo\").unwrap(),
            Some(TrustValue::Trusted)
        );
        set(&dir, r"C:\work\demo", false).unwrap();
        assert_eq!(
            status(&dir, r"C:\work\demo").unwrap(),
            Some(TrustValue::Untrusted)
        );
    }

    #[test]
    fn corrupt_registry_reads_untrusted_and_set_rewrites() {
        let dir = tempdir();
        fs::write(trust_path(&dir), b"{not json").unwrap();
        assert_eq!(status(&dir, r"C:\work\demo").unwrap(), None);
        set(&dir, r"C:\work\demo", true).unwrap();
        assert_eq!(
            status(&dir, r"C:\work\demo").unwrap(),
            Some(TrustValue::Trusted)
        );
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("workspace-trust.json.corrupt-")
        }));
    }

    #[test]
    fn utf8_bom_registry_is_read() {
        let dir = tempdir();
        let json = r#"{"version":1,"workspaces":{"c:\\work":"trusted"}}"#;
        fs::write(trust_path(&dir), format!("\u{feff}{json}")).unwrap();
        assert_eq!(
            status(&dir, r"C:\work\demo").unwrap(),
            Some(TrustValue::Trusted)
        );
        // A write must keep entries instead of rewriting the file as corrupt.
        set(&dir, r"C:\work\other", true).unwrap();
        assert_eq!(
            status(&dir, r"C:\work\demo").unwrap(),
            Some(TrustValue::Trusted)
        );
    }

    #[test]
    fn matching_root_prefers_longest_trusted_prefix() {
        let dir = tempdir();
        set(&dir, r"C:\repo", true).unwrap();
        set(&dir, r"C:\repo\sub", true).unwrap();
        assert_eq!(
            status(&dir, r"C:\repo\sub\src").unwrap(),
            Some(TrustValue::Trusted)
        );
        assert_eq!(
            matching_root(&dir, r"C:\repo\sub\src"),
            Some(PathBuf::from(r"C:\repo\sub"))
        );
        assert_eq!(status(&dir, r"C:\repo2").unwrap(), None);
        assert_eq!(matching_root(&dir, r"C:\repo2"), None);
    }

    #[test]
    fn trusted_parent_covers_descendants() {
        let dir = tempdir();
        set(&dir, r"C:\repo", true).unwrap();
        assert_eq!(
            status(&dir, r"C:\repo\sub").unwrap(),
            Some(TrustValue::Trusted)
        );
    }

    #[test]
    fn untrusted_parent_covers_descendants() {
        let dir = tempdir();
        set(&dir, r"C:\repo", false).unwrap();
        assert_eq!(
            status(&dir, r"C:\repo\sub").unwrap(),
            Some(TrustValue::Untrusted)
        );
    }

    #[test]
    fn explicit_child_entry_wins_over_parent() {
        let dir = tempdir();
        set(&dir, r"C:\repo", true).unwrap();
        set(&dir, r"C:\repo\sub", false).unwrap();
        assert_eq!(
            status(&dir, r"C:\repo\sub\src").unwrap(),
            Some(TrustValue::Untrusted)
        );
        assert_eq!(matching_root(&dir, r"C:\repo\sub\src"), None);
    }

    #[test]
    fn normalizes_verbatim_and_trailing_separators() {
        assert_eq!(
            normalize_key(Path::new(r"\\?\C:\Repo\")),
            normalize_key(Path::new(r"C:\repo"))
        );
    }

    #[test]
    fn fallback_keys_resolve_parent_components() {
        let dir = tempdir();
        let missing = dir.join("trusted").join("..").join("outside");
        set(&dir, missing.to_str().unwrap(), true).unwrap();

        assert_eq!(
            status(&dir, dir.join("outside").to_str().unwrap()).unwrap(),
            Some(TrustValue::Trusted)
        );
    }

    /// R5 F2: these three were the only local-filesystem commands in the package
    /// without the scope guard. `normalize_key` canonicalizes with a local
    /// fallback, so a remote workspace's path became a *local* root that
    /// `matching_root` then trusted forever -- exactly the reuse TECH.md:159
    /// forbids. Before the guard was added, the same calls wrote the registry.
    #[test]
    fn remote_scope_never_writes_the_local_trust_registry() {
        let temp = tempdir();
        let mut state = crate::workspace_scope::test_backend_state();
        state.home = temp.to_path_buf();
        let remote = "/home/u/project";

        // Two ways to declare a remote workspace: an SSH profile selected but not
        // dialled, and a live remote session on the bundled backend.
        for ssh_profile_selected in [true, false] {
            state.set_active(if ssh_profile_selected {
                crate::goose::ActiveBackend::External {
                    id: "ssh-dev".to_string(),
                    kind: "ssh",
                }
            } else {
                crate::goose::ActiveBackend::Bundled
            });
            *state
                .remote_state
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                crate::bootstrap::RemoteConnectionState::Connected;

            assert!(set_trust(&state, remote, true).is_err());
            assert!(trust_status(&state, remote).is_err());
            assert!(list_trust(&state).is_err());
            assert!(
                !trust_path(&temp).exists(),
                "a remote scope still wrote {}",
                trust_path(&temp).display()
            );
        }

        // The guard is scope-only: the same call under a local scope still lands,
        // so this cannot be read as the registry having stopped working.
        *state
            .remote_state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
            crate::bootstrap::RemoteConnectionState::Idle;
        state.set_active(crate::goose::ActiveBackend::Bundled);
        set_trust(&state, remote, true).expect("local scope still trusts");
        assert!(trust_path(&temp).exists());
        assert!(list_trust(&state)
            .expect("list is readable locally")
            .iter()
            .any(|entry| entry.path == normalize_key(Path::new(remote))));
    }

    #[test]
    fn require_trusted_fails_closed_for_missing_and_untrusted() {
        let dir = tempdir();
        assert!(!is_trusted(&dir, r"C:\work\demo"));
        assert!(require_trusted(&dir, r"C:\work\demo", "执行工作区内容").is_err());

        set(&dir, r"C:\work\demo", false).unwrap();
        assert!(!is_trusted(&dir, r"C:\work\demo"));
        assert!(require_trusted(&dir, r"C:\work\demo", "执行工作区内容").is_err());

        set(&dir, r"C:\work\demo", true).unwrap();
        assert!(is_trusted(&dir, r"C:\work\demo"));
        assert!(require_trusted(&dir, r"C:\work\demo", "执行工作区内容").is_ok());
    }

    /// One command's body, signature to its closing brace. `tauri::State` cannot
    /// be built in a unit test, so trust gates are pinned structurally: the
    /// guard must appear before the first side-effecting action.
    fn command_body(source: &str, signature: &str) -> String {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("no {signature} in the source"));
        let rest = &source[start..];
        let end = rest.find("\n}").unwrap_or(rest.len());
        rest[..end].to_string()
    }

    #[test]
    fn trusted_entries_guard_before_side_effects() {
        let workspace = include_str!("workspace.rs").replace("\r\n", "\n");
        let library = include_str!("library.rs").replace("\r\n", "\n");
        let lsp = include_str!("lsp.rs").replace("\r\n", "\n");
        let html = include_str!("html_preview.rs").replace("\r\n", "\n");
        let mcp_import = include_str!("mcp_import.rs").replace("\r\n", "\n");

        let guarded = [
            (
                "workspace_git_checkout",
                command_body(&workspace, "pub async fn workspace_git_checkout("),
                "require_trusted_workspace",
                "spawn_blocking",
            ),
            (
                "workspace_git_worktree_create",
                command_body(&workspace, "pub async fn workspace_git_worktree_create("),
                "require_trusted_workspace",
                "spawn_blocking",
            ),
            (
                "library_remove",
                command_body(&library, "pub fn library_remove("),
                "require_trusted_workspace",
                "remove_skill",
            ),
            (
                "library_plan",
                command_body(&library, "pub fn library_plan("),
                "workspace_trusted",
                "plan_update",
            ),
            (
                "library_apply",
                command_body(&library, "pub fn library_apply("),
                "workspace_trusted",
                "apply_plan",
            ),
            (
                "zoder_stub_sync",
                command_body(&library, "pub fn zoder_stub_sync("),
                "workspace_trusted",
                "sync_zoder_stub",
            ),
            (
                "lsp_diagnostics",
                command_body(&lsp, "pub async fn lsp_diagnostics("),
                "diagnostics_trusted",
                "spawn_blocking",
            ),
            (
                "prepare_workspace_html",
                command_body(&html, "pub fn prepare_workspace_html("),
                "workspace_trust::require_trusted",
                "resolve_html_path",
            ),
            (
                "mcp_import_scan",
                command_body(&mcp_import, "pub fn mcp_import_scan("),
                "workspace_trusted",
                "scan_workspace_configs",
            ),
        ];

        for (name, body, guard, action) in guarded {
            let guard_at = body
                .find(guard)
                .unwrap_or_else(|| panic!("{name} lost its workspace-trust guard"));
            let action_at = body
                .find(action)
                .unwrap_or_else(|| panic!("{name} no longer calls {action}"));
            assert!(
                guard_at < action_at,
                "{name} reads workspace trust only after {action} has already run"
            );
        }
    }
}
