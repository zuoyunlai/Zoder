//! Server-side mirror of the UI feature switches (`features.json`).
//!
//! The WebView keeps the authoritative UI copy in localStorage; the UI syncs
//! this versioned file so Rust-side commands can enforce the same kill switches
//! (NFR-006 / FR-003). Missing or corrupt files fall back to the documented
//! defaults (risky/new switches off), so a broken file can never enable a
//! gated capability.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const FEATURES_FILE: &str = "features.json";
pub const VERSION: u32 = 1;
const CORRUPT_PREFIX: &str = "features.corrupt-";
const MAX_BYTES: usize = crate::persist::DEFAULT_MAX_BYTES;

pub const ATTENTION_CENTER: &str = "AttentionCenter";
pub const CONTEXT_CHIPS: &str = "ContextChips";
pub const ELICITATION: &str = "Elicitation";
pub const SYMBOL_INDEX: &str = "SymbolIndex";
pub const LSP_DIAGNOSTICS: &str = "LspDiagnostics";
pub const SUBAGENT_TASKS: &str = "SubagentTasks";
pub const DICTATION: &str = "Dictation";
pub const PREVIEW: &str = "Preview";
pub const LOCAL_CONTROL: &str = "LocalControl";
pub const TERMINAL: &str = "Terminal";
pub const EXTERNAL_BACKEND: &str = "ExternalBackend";
pub const REMOTE_WORKSPACE: &str = "RemoteWorkspace";
pub const MULTI_BACKEND: &str = "MultiBackend";
pub const SHARED_LIBRARY: &str = "SharedLibrary";
pub const ZODER_MCP: &str = "ZoderMcp";
pub const TERMINAL_BACKEND: &str = "TerminalBackend";

/// Mirrors `ui/src/features.ts` (`FEATURE_DEFINITIONS` defaults).
pub const DEFAULTS: [(&str, bool); 16] = [
    (ATTENTION_CENTER, true),
    (CONTEXT_CHIPS, true),
    (ELICITATION, true),
    (SYMBOL_INDEX, true),
    (LSP_DIAGNOSTICS, false),
    (SUBAGENT_TASKS, true),
    (DICTATION, true),
    (PREVIEW, true),
    (LOCAL_CONTROL, true),
    (TERMINAL, false),
    (EXTERNAL_BACKEND, false),
    (REMOTE_WORKSPACE, false),
    (MULTI_BACKEND, false),
    (SHARED_LIBRARY, false),
    (ZODER_MCP, false),
    (TERMINAL_BACKEND, false),
];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeaturesFile {
    pub version: u32,
    #[serde(default)]
    pub flags: BTreeMap<String, bool>,
}

pub fn features_path(root: &Path) -> PathBuf {
    root.join(FEATURES_FILE)
}

fn is_known(id: &str) -> bool {
    DEFAULTS.iter().any(|(name, _)| *name == id)
}

pub fn default_for(id: &str) -> bool {
    DEFAULTS
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, value)| *value)
        .unwrap_or(false)
}

pub fn defaults() -> BTreeMap<String, bool> {
    DEFAULTS
        .iter()
        .map(|(name, value)| ((*name).to_string(), *value))
        .collect()
}

fn merged(file: &FeaturesFile) -> BTreeMap<String, bool> {
    let mut flags = defaults();
    for (key, value) in &file.flags {
        if is_known(key) {
            flags.insert(key.clone(), *value);
        }
    }
    flags
}

pub fn load_flags(root: &Path) -> Result<BTreeMap<String, bool>, String> {
    let path = features_path(root);
    match crate::persist::load_json::<FeaturesFile>(&path, MAX_BYTES, CORRUPT_PREFIX)? {
        Some(file) if file.version == VERSION => Ok(merged(&file)),
        Some(file) => Err(format!(
            "{} 的版本 {} 不受支持",
            path.display(),
            file.version
        )),
        None => Ok(defaults()),
    }
}

/// Fail-closed read for backend gates: corrupt/unsupported files fall back to
/// the built-in defaults (all risky/new switches off).
pub fn is_enabled(root: &Path, id: &str) -> bool {
    load_flags(root)
        .map(|flags| flags.get(id).copied().unwrap_or_else(|| default_for(id)))
        .unwrap_or_else(|_| default_for(id))
}

pub fn is_enabled_in_data_root(id: &str) -> bool {
    crate::data_root()
        .map(|root| is_enabled(&root, id))
        .unwrap_or(false)
}

pub fn require_enabled(root: &Path, id: &str) -> Result<(), String> {
    if is_enabled(root, id) {
        Ok(())
    } else {
        Err(format!("功能开关未开启：{id}"))
    }
}

/// Command-side gate using the application data root.
pub fn require(id: &str) -> Result<(), String> {
    require_enabled(&crate::data_root()?, id)
}

/// Transport-level gate for backend profile commands: terminal-hosted profiles
/// need `TerminalBackend`; other external transports need `ExternalBackend`.
pub fn require_backend_transport(
    root: &Path,
    transport: &crate::backend::BackendTransport,
) -> Result<(), String> {
    match transport {
        crate::backend::BackendTransport::Bundled => Ok(()),
        crate::backend::BackendTransport::Terminal { .. } => {
            require_enabled(root, TERMINAL_BACKEND)
        }
        _ => require_enabled(root, EXTERNAL_BACKEND),
    }
}

/// Merges incoming switches into the persisted file under the shared
/// single-writer lock and returns the effective map.
pub fn set_flags(
    root: &Path,
    incoming: BTreeMap<String, bool>,
) -> Result<BTreeMap<String, bool>, String> {
    for key in incoming.keys() {
        if !is_known(key) {
            return Err(format!("未知功能开关：{key}"));
        }
    }
    let path = features_path(root);
    crate::persist::with_locked_file::<FeaturesFile, Result<BTreeMap<String, bool>, String>>(
        &path,
        MAX_BYTES,
        CORRUPT_PREFIX,
        |file| {
            if file.version != 0 && file.version != VERSION {
                return Err(format!(
                    "{} 的版本 {} 不受支持",
                    path.display(),
                    file.version
                ));
            }
            let mut flags = merged(file);
            for (key, value) in incoming {
                flags.insert(key, value);
            }
            file.version = VERSION;
            file.flags = flags.clone();
            Ok(flags)
        },
    )?
}

#[tauri::command]
pub fn features_get() -> Result<BTreeMap<String, bool>, String> {
    load_flags(&crate::data_root()?)
}

fn should_stop_pooled_runtimes(
    before: &BTreeMap<String, bool>,
    after: &BTreeMap<String, bool>,
) -> bool {
    let turned_off = |id: &str| {
        before.get(id).copied().unwrap_or_else(|| default_for(id))
            && !after.get(id).copied().unwrap_or_else(|| default_for(id))
    };
    turned_off(MULTI_BACKEND) || turned_off(EXTERNAL_BACKEND)
}

#[tauri::command]
pub fn features_set(
    flags: BTreeMap<String, bool>,
    state: tauri::State<'_, crate::goose::BackendState>,
) -> Result<BTreeMap<String, bool>, String> {
    let root = crate::data_root()?;
    let before = load_flags(&root).unwrap_or_else(|_| defaults());
    let after = set_flags(&root, flags)?;
    if should_stop_pooled_runtimes(&before, &after) {
        crate::bootstrap::stop_pooled_runtimes(&state);
    }
    Ok(after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zoder-features-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn defaults_match_ui_and_risky_switches_start_off() {
        let root = temp_root("defaults");
        for id in [
            MULTI_BACKEND,
            SHARED_LIBRARY,
            ZODER_MCP,
            TERMINAL_BACKEND,
            EXTERNAL_BACKEND,
            REMOTE_WORKSPACE,
            TERMINAL,
            LSP_DIAGNOSTICS,
        ] {
            assert!(!is_enabled(&root, id), "{id} must default off");
            assert!(require_enabled(&root, id).is_err());
        }
        assert!(is_enabled(&root, ATTENTION_CENTER));
        assert!(is_enabled(&root, LOCAL_CONTROL));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn disabling_multi_backend_or_external_backend_stops_pooled_runtimes() {
        let mut before = defaults();
        let mut after = before.clone();
        assert!(!should_stop_pooled_runtimes(&before, &after));
        before.insert(MULTI_BACKEND.to_string(), true);
        after.insert(MULTI_BACKEND.to_string(), true);
        assert!(!should_stop_pooled_runtimes(&before, &after));
        after.insert(MULTI_BACKEND.to_string(), false);
        assert!(should_stop_pooled_runtimes(&before, &after));

        let mut external_before = defaults();
        external_before.insert(EXTERNAL_BACKEND.to_string(), true);
        let mut external_after = external_before.clone();
        external_after.insert(EXTERNAL_BACKEND.to_string(), false);
        assert!(should_stop_pooled_runtimes(
            &external_before,
            &external_after
        ));
        assert!(!should_stop_pooled_runtimes(&after, &external_after));
    }

    #[test]
    fn set_flags_merges_serially_validates_keys_and_round_trips() {
        let root = temp_root("set");
        assert!(set_flags(&root, BTreeMap::from([("NotAFeature".to_string(), true)])).is_err());
        let flags = set_flags(&root, BTreeMap::from([(MULTI_BACKEND.to_string(), true)])).unwrap();
        assert!(flags.get(MULTI_BACKEND) == Some(&true));
        assert_eq!(flags.get(ATTENTION_CENTER), Some(&true));
        let flags = set_flags(
            &root,
            BTreeMap::from([
                (SHARED_LIBRARY.to_string(), true),
                (ZODER_MCP.to_string(), true),
            ]),
        )
        .unwrap();
        assert_eq!(flags.get(MULTI_BACKEND), Some(&true));
        assert_eq!(flags.get(SHARED_LIBRARY), Some(&true));
        assert_eq!(load_flags(&root).unwrap(), flags);
        // Turning something off is persisted too.
        set_flags(&root, BTreeMap::from([(MULTI_BACKEND.to_string(), false)])).unwrap();
        assert!(!is_enabled(&root, MULTI_BACKEND));
        assert!(is_enabled(&root, SHARED_LIBRARY));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn corrupt_or_wrong_version_files_fail_closed() {
        let root = temp_root("corrupt");
        fs::write(features_path(&root), b"{not json").unwrap();
        assert!(load_flags(&root).is_err());
        assert!(!is_enabled(&root, MULTI_BACKEND));
        assert!(!is_enabled(&root, ZODER_MCP));
        // Loading a corrupt file backs it up and leaves it for inspection.
        assert!(fs::read_dir(&root).unwrap().flatten().any(|entry| entry
            .file_name()
            .to_string_lossy()
            .starts_with(CORRUPT_PREFIX)));

        fs::write(features_path(&root), br#"{"version":99,"flags":{}}"#).unwrap();
        assert!(load_flags(&root).is_err());
        assert!(!is_enabled(&root, MULTI_BACKEND));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn concurrent_feature_toggles_do_not_lose_updates() {
        let root = temp_root("race");
        let ids = [
            (MULTI_BACKEND, true),
            (SHARED_LIBRARY, true),
            (ZODER_MCP, true),
            (TERMINAL_BACKEND, true),
        ];
        let handles: Vec<_> = ids
            .into_iter()
            .map(|(id, value)| {
                let root = root.clone();
                std::thread::spawn(move || {
                    set_flags(&root, BTreeMap::from([(id.to_string(), value)])).unwrap();
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        let flags = load_flags(&root).unwrap();
        for (id, _) in ids {
            assert_eq!(flags.get(id), Some(&true), "{id}");
        }
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn transport_gate_requires_the_matching_feature_and_bundled_is_always_allowed() {
        let root = temp_root("transport");
        use crate::backend::BackendTransport;
        assert!(require_backend_transport(&root, &BackendTransport::Bundled).is_ok());
        let stdio = BackendTransport::Stdio {
            command: "node".to_string(),
            args: vec![],
            cwd: String::new(),
            env_names: vec![],
        };
        let terminal = BackendTransport::Terminal {
            command: "node".to_string(),
            args: vec![],
            cwd: String::new(),
            env_names: vec![],
        };
        assert!(require_backend_transport(&root, &stdio).is_err());
        assert!(require_backend_transport(&root, &terminal).is_err());
        set_flags(
            &root,
            BTreeMap::from([
                (EXTERNAL_BACKEND.to_string(), true),
                (TERMINAL_BACKEND.to_string(), true),
            ]),
        )
        .unwrap();
        assert!(require_backend_transport(&root, &stdio).is_ok());
        assert!(require_backend_transport(&root, &terminal).is_ok());
        fs::remove_dir_all(root).ok();
    }
}
