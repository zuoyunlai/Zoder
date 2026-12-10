//! Built-in adapter presets (FR-016, AC-017) — EB T028.
//!
//! Mirrors `ui/src/backendPresets.ts` value for value; both suites assert the
//! same invariants. A preset is a read-only form template: selecting one only
//! prefills a `BackendProfile`, which still passes `backend::validate_profile`
//! and the FR-012 command confirmation. Nothing here installs, upgrades or
//! starts a backend, and nothing here spawns a process.
//!
//! Command names stay bare (`goose`, `npx`, `gemini`). `build_stdio_command`
//! only accepts a command that names an existing file, and resolving these
//! names — including the Windows `npx.cmd` wrapper — is EB T029/T030, so a
//! preset is never a runtime profile.
//!
//! Everything below is public for EB T029 (dependency probing) and EB T031
//! (the selector); no runtime code reads it yet.
#![allow(dead_code)] // consumer is EB T029, added after this task

/// Sentinel: this preset runs whatever version the user installed.
pub const USER_INSTALLED_VERSION: &str = "user-installed";

/// The dependencies a preset may name and `where.exe` is asked about on
/// Windows (TECH.md §1.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dependency {
    Goose,
    Gemini,
    Node,
    Npx,
}

impl Dependency {
    /// Every token, in table order.
    pub const ALL: [Dependency; 4] = [
        Dependency::Goose,
        Dependency::Gemini,
        Dependency::Node,
        Dependency::Npx,
    ];

    /// Table spelling, shared with the TS table.
    pub fn token(self) -> &'static str {
        match self {
            Dependency::Goose => "goose",
            Dependency::Gemini => "gemini",
            Dependency::Node => "node",
            Dependency::Npx => "npx",
        }
    }

    /// Argument handed to `where.exe`, deliberately the bare token rather than
    /// `npx.cmd`: `where.exe` appends PATHEXT (`where npm` lists both `npm` and
    /// `npm.cmd`), so the probe finds the shim. Turning a hit into a spawnable
    /// file is EB T030's wrapper, which is why probing and spawning do not
    /// share a name here.
    pub fn where_name(self) -> &'static str {
        self.token()
    }

    pub fn from_token(token: &str) -> Option<Dependency> {
        Dependency::ALL
            .into_iter()
            .find(|dependency| dependency.token() == token)
    }
}

/// Stable id for the authentication hint. The sentence itself belongs to the
/// selector (EB T031), so the preset carries the key and the UI carries copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthHint {
    GooseProviderConfig,
    ClaudeLogin,
    CodexAppServer,
    GeminiLogin,
}

impl AuthHint {
    pub fn id(self) -> &'static str {
        match self {
            AuthHint::GooseProviderConfig => "goose-provider-config",
            AuthHint::ClaudeLogin => "claude-login",
            AuthHint::CodexAppServer => "codex-app-server",
            AuthHint::GeminiLogin => "gemini-login",
        }
    }
}

/// One read-only preset row. Field order matches the TS type.
#[derive(Clone, Copy, Debug)]
pub struct BackendPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub command: &'static str,
    pub args: &'static [&'static str],
    /// Verified on 2026-12-09, or `USER_INSTALLED_VERSION`.
    pub verified_version: &'static str,
    pub dependencies: &'static [Dependency],
    pub source_url: &'static str,
    pub auth_hint: AuthHint,
}

pub const BACKEND_PRESETS: [BackendPreset; 4] = [
    BackendPreset {
        id: "goose",
        label: "Goose",
        command: "goose",
        args: &["acp"],
        // Follows the in-repo patch pin `patches/goose/README.md` (v1.62.0).
        verified_version: "v1.62.0",
        dependencies: &[Dependency::Goose],
        source_url: "https://github.com/aaif-goose/goose",
        auth_hint: AuthHint::GooseProviderConfig,
    },
    BackendPreset {
        id: "claude-code",
        label: "Claude Code",
        command: "npx",
        args: &["-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
        verified_version: "0.116.0",
        dependencies: &[Dependency::Node, Dependency::Npx],
        source_url: "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp",
        auth_hint: AuthHint::ClaudeLogin,
    },
    BackendPreset {
        id: "codex",
        label: "Codex",
        command: "npx",
        args: &["-y", "@agentclientprotocol/codex-acp@2.13.0"],
        verified_version: "2.13.0",
        dependencies: &[Dependency::Node, Dependency::Npx],
        source_url: "https://www.npmjs.com/package/@agentclientprotocol/codex-acp",
        auth_hint: AuthHint::CodexAppServer,
    },
    BackendPreset {
        id: "gemini",
        label: "Gemini CLI",
        command: "gemini",
        args: &["--acp"],
        verified_version: USER_INSTALLED_VERSION,
        dependencies: &[Dependency::Gemini],
        source_url: "https://geminicli.com/docs/cli/acp-mode",
        auth_hint: AuthHint::GeminiLogin,
    },
];

/// The preset with this id, or `None` for anything that is not built in.
pub fn preset(id: &str) -> Option<&'static BackendPreset> {
    BACKEND_PRESETS.iter().find(|preset| preset.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TS_TABLE: &str = include_str!("../../../../ui/src/backendPresets.ts");

    /// `@agentclientprotocol/<name>@<semver>` — the pin form npx presets use.
    fn pinned_version(argument: &str) -> Option<&str> {
        let (name, version) = argument.rsplit_once('@')?;
        if !name.starts_with("@agentclientprotocol/") {
            return None;
        }
        let numeric = version.split('.').count() == 3
            && version
                .split('.')
                .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
        numeric.then_some(version)
    }

    /// Every user-facing string a preset carries; used by the secret sweep.
    fn strings(preset: &BackendPreset) -> impl Iterator<Item = &'static str> {
        [
            preset.id,
            preset.label,
            preset.command,
            preset.verified_version,
            preset.source_url,
        ]
        .into_iter()
        .chain(preset.args.iter().copied())
        .chain(std::iter::once(preset.auth_hint.id()))
    }

    #[test]
    fn lists_the_four_adapter_presets_exactly_once() {
        let mut ids: Vec<&str> = BACKEND_PRESETS.iter().map(|preset| preset.id).collect();
        ids.sort_unstable();
        assert_eq!(ids, ["claude-code", "codex", "gemini", "goose"]);
    }

    #[test]
    fn keeps_every_command_a_bare_name() {
        for preset in &BACKEND_PRESETS {
            assert_eq!(preset.command, preset.command.trim(), "{}", preset.id);
            assert!(
                !preset
                    .command
                    .contains(|c: char| c == '/' || c == '\\' || c.is_whitespace() || c == '='),
                "{} keeps a bare command",
                preset.id
            );
            let lower = preset.command.to_ascii_lowercase();
            assert!(
                !lower.ends_with(".exe") && !lower.ends_with(".cmd") && !lower.ends_with(".bat"),
                "{} would claim a resolved executable",
                preset.id
            );
        }
    }

    #[test]
    fn gives_every_preset_a_non_empty_argument() {
        for preset in &BACKEND_PRESETS {
            assert!(!preset.args.is_empty(), "{}", preset.id);
            for argument in preset.args {
                assert!(!argument.is_empty(), "{}", preset.id);
            }
        }
    }

    #[test]
    fn pins_each_npx_package_to_the_version_verified_for_it() {
        for preset in BACKEND_PRESETS
            .iter()
            .filter(|preset| preset.command == "npx")
        {
            assert_eq!(preset.args[0], "-y", "{}", preset.id);
            let pinned: Vec<&str> = preset
                .args
                .iter()
                .filter_map(|argument| pinned_version(argument))
                .collect();
            assert_eq!(pinned.len(), 1, "{}", preset.id);
            assert_eq!(pinned[0], preset.verified_version, "{}", preset.id);
        }
    }

    #[test]
    fn leaves_the_version_unspecified_only_when_the_user_installed_it() {
        for preset in &BACKEND_PRESETS {
            assert!(!preset.verified_version.is_empty(), "{}", preset.id);
            if preset.verified_version == USER_INSTALLED_VERSION {
                assert_eq!(preset.id, "gemini");
            }
        }
        assert!(BACKEND_PRESETS
            .iter()
            .any(|preset| preset.verified_version == USER_INSTALLED_VERSION));
    }

    #[test]
    fn points_every_preset_at_a_plain_https_source() {
        for preset in &BACKEND_PRESETS {
            let rest = preset
                .source_url
                .strip_prefix("https://")
                .unwrap_or_else(|| panic!("{} source is not https", preset.id));
            assert!(!rest.is_empty(), "{}", preset.id);
            // No query or fragment, so the link cannot smuggle a parameter in
            // as a "source". `@` stays legal: npm scopes use it.
            assert!(
                !rest.contains(['?', '#']),
                "{} source carries a query or fragment",
                preset.id
            );
        }
    }

    #[test]
    fn probes_only_the_dependencies_tech_md_names() {
        for preset in &BACKEND_PRESETS {
            assert!(!preset.dependencies.is_empty(), "{}", preset.id);
            for (index, dependency) in preset.dependencies.iter().enumerate() {
                assert!(
                    Dependency::ALL.contains(dependency),
                    "{} dependency {index} is not a known token",
                    preset.id
                );
                assert!(
                    !preset.dependencies[..index].contains(dependency),
                    "{} repeats a dependency",
                    preset.id
                );
            }
        }
    }

    #[test]
    fn carries_no_credential_or_zoder_owned_field() {
        for preset in &BACKEND_PRESETS {
            for text in strings(preset) {
                let lower = text.to_ascii_lowercase();
                for forbidden in ["zoder_", "secret", "token", "api_key", "apikey", "password"] {
                    assert!(
                        !lower.contains(forbidden),
                        "{} carries {forbidden}",
                        preset.id
                    );
                }
            }
        }
    }

    #[test]
    fn gives_every_preset_its_own_authentication_hint() {
        for (index, preset) in BACKEND_PRESETS.iter().enumerate() {
            assert!(!preset.auth_hint.id().is_empty(), "{}", preset.id);
            assert!(
                !BACKEND_PRESETS[..index]
                    .iter()
                    .any(|earlier| earlier.auth_hint == preset.auth_hint),
                "{} repeats an auth hint",
                preset.id
            );
        }
    }

    #[test]
    fn maps_every_dependency_to_the_where_exe_probe_name() {
        for dependency in Dependency::ALL {
            assert_eq!(dependency.where_name(), dependency.token());
            assert_eq!(Dependency::from_token(dependency.token()), Some(dependency));
        }
        // The probe asks for the shim's bare name; only spawning needs the
        // `.cmd`, which is EB T030's wrapper.
        assert_eq!(Dependency::Npx.where_name(), "npx");
        assert_eq!(Dependency::from_token("npx.cmd"), None);
        assert_eq!(Dependency::from_token("ZODER_GOOSE"), None);
    }

    #[test]
    fn finds_a_preset_by_id_and_nothing_else() {
        assert_eq!(preset("codex").map(|found| found.command), Some("npx"));
        assert!(preset("bundled").is_none());
    }

    /// The two tables are hand-mirrored; this is a presence check, not a
    /// positional diff, so a value moved between two presets would still pass.
    /// Keeping both tables this short is the real guard.
    #[test]
    fn rust_rows_still_appear_in_the_typescript_table() {
        for preset in &BACKEND_PRESETS {
            assert!(
                TS_TABLE.contains(&format!("id: \"{}\"", preset.id)),
                "{} is missing from backendPresets.ts",
                preset.id
            );
            assert!(
                TS_TABLE.contains(&format!("command: \"{}\"", preset.command)),
                "{} command drifted",
                preset.id
            );
            assert!(
                TS_TABLE.contains(&format!("\"{}\"", preset.verified_version)),
                "{} version drifted",
                preset.id
            );
            assert!(
                TS_TABLE.contains(&format!("\"{}\"", preset.source_url)),
                "{} source drifted",
                preset.id
            );
            for argument in preset.args {
                assert!(
                    TS_TABLE.contains(&format!("\"{argument}\"")),
                    "{} argument {argument} drifted",
                    preset.id
                );
            }
        }
    }
}
