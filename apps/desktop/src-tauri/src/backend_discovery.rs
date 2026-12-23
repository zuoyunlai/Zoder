//! Local backend discovery (P1 T016/T017 / FR-008).
//!
//! `backend_discover` returns a flat candidate list derived from the mirrored
//! preset catalog plus `where.exe` dependency probes. It never spawns a candidate
//! agent, never reads credential/config files, never touches the network, and
//! never writes `backends.json`; the UI groups the list for the wizard.

use crate::backend::{self, DependencyProbe};
use crate::backend_presets::{BackendPreset, BACKEND_PRESETS};
use crate::backend_profile::{BackendProfile, BackendTransport, BackendsFile};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedInfo {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredBackend {
    pub preset_id: String,
    pub label: String,
    pub command: String,
    pub args: Vec<String>,
    pub available: bool,
    /// `configured | discovered | needs-dependency | not-found`.
    pub group: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    pub dependencies: Vec<DependencyProbe>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_version: Option<String>,
    pub surface: String,
    pub auth_hint: String,
    pub source_url: String,
    pub verified: VerifiedInfo,
}

fn unavailable(token: &str) -> DependencyProbe {
    DependencyProbe {
        token: token.to_string(),
        available: false,
        resolved: Vec::new(),
    }
}

fn command_name_matches(command: &str, preset_command: &str) -> bool {
    let base = Path::new(command)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(command)
        .to_ascii_lowercase();
    let base = base.strip_suffix(".exe").unwrap_or(&base);
    base == preset_command.to_ascii_lowercase()
}

fn profile_matches_preset(preset: &BackendPreset, profile: &BackendProfile) -> bool {
    let BackendTransport::Stdio { command, args, .. } = &profile.transport else {
        return false;
    };
    if command_name_matches(command, preset.command)
        && !preset.args.iter().any(|arg| arg.contains('@'))
    {
        return true;
    }
    // npx presets share the bare `npx` command; the pinned package argument is
    // what identifies which adapter a profile configures.
    preset
        .args
        .iter()
        .filter(|arg| arg.contains('@'))
        .any(|arg| args.iter().any(|configured| configured == arg))
}

/// Pure builder so grouping and fields are testable without touching Windows.
pub fn build_discovery(probes: &[DependencyProbe], file: &BackendsFile) -> Vec<DiscoveredBackend> {
    let by_token: HashMap<&str, &DependencyProbe> = probes
        .iter()
        .map(|probe| (probe.token.as_str(), probe))
        .collect();
    BACKEND_PRESETS
        .iter()
        .map(|preset| {
            let dependencies: Vec<DependencyProbe> = preset
                .dependencies
                .iter()
                .map(|dependency| {
                    by_token
                        .get(dependency.token())
                        .map(|probe| (*probe).clone())
                        .unwrap_or_else(|| unavailable(dependency.token()))
                })
                .collect();
            let available =
                !dependencies.is_empty() && dependencies.iter().all(|probe| probe.available);
            let configured = file
                .profiles
                .iter()
                .any(|profile| profile_matches_preset(preset, profile));
            let group = if available && configured {
                "configured"
            } else if available {
                "discovered"
            } else if dependencies.iter().any(|probe| probe.available) {
                "needs-dependency"
            } else {
                "not-found"
            };
            let resolved = dependencies
                .iter()
                .filter(|probe| probe.available)
                .flat_map(|probe| probe.resolved.iter())
                .next()
                .cloned();
            DiscoveredBackend {
                preset_id: preset.id.to_string(),
                label: preset.label.to_string(),
                command: preset.command.to_string(),
                args: preset.args.iter().map(|arg| arg.to_string()).collect(),
                available,
                group: group.to_string(),
                resolved,
                dependencies,
                min_version: (!preset.min_version.is_empty())
                    .then(|| preset.min_version.to_string()),
                surface: preset.surface.to_string(),
                auth_hint: preset.auth_hint.id().to_string(),
                source_url: preset.source_url.to_string(),
                verified: VerifiedInfo {
                    status: preset.verified_status.to_string(),
                    verified_at: (!preset.verified_at.is_empty())
                        .then(|| preset.verified_at.to_string()),
                },
            }
        })
        .collect()
}

/// Flat candidate list; the UI merges configured profiles and groups the rows.
#[tauri::command]
pub fn backend_discover() -> Vec<DiscoveredBackend> {
    let probes = backend::probe_preset_dependencies_parallel();
    let file = crate::data_root()
        .ok()
        .and_then(|root| backend::load(&root).ok())
        .unwrap_or_default();
    build_discovery(&probes, &file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend_profile::BackendsFile;

    fn probe(token: &str, available: bool, path: Option<&str>) -> DependencyProbe {
        DependencyProbe {
            token: token.to_string(),
            available,
            resolved: path.map(|path| vec![path.to_string()]).unwrap_or_default(),
        }
    }

    #[test]
    fn groups_candidates_into_discovered_needs_dependency_and_not_found() {
        let probes = vec![
            probe("goose", true, Some("C:\\tools\\goose.exe")),
            probe("gemini", false, None),
            probe("node", true, Some("C:\\node\\node.exe")),
            probe("npx", true, Some("C:\\node\\npx.cmd")),
        ];
        let rows = build_discovery(&probes, &BackendsFile::default());
        assert_eq!(rows.len(), 4);
        let goose = rows.iter().find(|row| row.preset_id == "goose").unwrap();
        assert_eq!(goose.group, "discovered");
        assert_eq!(goose.resolved.as_deref(), Some("C:\\tools\\goose.exe"));
        assert_eq!(goose.min_version.as_deref(), Some("v1.62.0"));
        assert_eq!(goose.surface, "structured");
        assert_eq!(goose.verified.status, "verified");
        assert_eq!(goose.verified.verified_at.as_deref(), Some("2026-12-10"));

        let claude = rows
            .iter()
            .find(|row| row.preset_id == "claude-code")
            .unwrap();
        assert_eq!(claude.group, "discovered");
        assert_eq!(claude.dependencies.len(), 2);

        let gemini = rows.iter().find(|row| row.preset_id == "gemini").unwrap();
        assert_eq!(gemini.group, "not-found");
        assert_eq!(gemini.verified.status, "user-installed");

        let missing_npx = vec![
            probe("goose", false, None),
            probe("gemini", false, None),
            probe("node", true, Some("C:\\node\\node.exe")),
            probe("npx", false, None),
        ];
        let rows = build_discovery(&missing_npx, &BackendsFile::default());
        let claude = rows
            .iter()
            .find(|row| row.preset_id == "claude-code")
            .unwrap();
        assert_eq!(claude.group, "needs-dependency");
        let claude = rows
            .iter()
            .find(|row| row.preset_id == "claude-code")
            .unwrap();
        assert!(!claude.available);
    }

    #[test]
    fn marks_a_matching_configured_profile_as_configured() {
        let probes = vec![
            probe("goose", false, None),
            probe("gemini", false, None),
            probe("node", true, Some("C:\\node\\node.exe")),
            probe("npx", true, Some("C:\\node\\npx.cmd")),
        ];
        let file = BackendsFile {
            version: 1,
            active_id: "bundled".to_string(),
            profiles: vec![BackendProfile {
                id: "claude".to_string(),
                name: "Claude".to_string(),
                transport: BackendTransport::Stdio {
                    command: "npx".to_string(),
                    args: vec![
                        "-y".to_string(),
                        "@agentclientprotocol/claude-agent-acp@0.116.0".to_string(),
                    ],
                    cwd: String::new(),
                    env_names: Vec::new(),
                },
                trusted_hash: None,
                preset: None,
            }],
        };
        let rows = build_discovery(&probes, &file);
        let claude = rows
            .iter()
            .find(|row| row.preset_id == "claude-code")
            .unwrap();
        assert_eq!(claude.group, "configured");
        let codex = rows.iter().find(|row| row.preset_id == "codex").unwrap();
        assert_eq!(codex.group, "discovered");
    }
}
