//! Built-in adapter presets (FR-016, AC-017) — EB T028.
//!
//! Mirrors `ui/src/backendPresets.ts` value for value; both suites assert the
//! same invariants. A preset is a read-only form template: selecting one only
//! prefills a `BackendProfile`, which still passes `backend::validate_profile`
//! and the FR-012 command confirmation. Nothing here installs, upgrades or
//! starts a backend, and nothing here spawns a process.
//!
//! Command names stay bare (`goose`, `npx`, `gemini`). `build_stdio_command`
//! only accepts a command that names an existing file. `where.exe` probing is
//! EB T029 (`backend::probe_preset_dependencies`); turning the `npx` shim into a
//! spawnable command — the Windows `npx.cmd` wrapper and its `npx-cli.js`
//! preference — is EB T030 (`backend::resolve_npx`). A preset is therefore never
//! itself a runtime profile.
//!
//! Everything below is public for EB T029 (dependency probing), EB T030 (the
//! `npx` preset resolution) and EB T031 (the selector); nothing else reads the
//! table yet. T029 reads `Dependency::ALL`, `token()` and `where_name()`, and
//! T030's `resolve_npx` reaches `Node` and `Npx` through the same accessors, so
//! each item that still has no non-test caller carries its own allow rather
//! than the whole file, and those allows go away when T031 reads the table.

/// Sentinel: this preset runs whatever version the user installed.
#[allow(dead_code)] // read by the preset table, which EB T031 consumes
pub const USER_INSTALLED_VERSION: &str = "user-installed";

/// The dependencies a preset may name and `where.exe` is asked about on
/// Windows (TECH.md §1.1). EB T029 probes `ALL` in this order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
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

    #[allow(dead_code)] // the selector (EB T031) is the first non-test caller
    pub fn from_token(token: &str) -> Option<Dependency> {
        Dependency::ALL
            .into_iter()
            .find(|dependency| dependency.token() == token)
    }
}

/// Stable id for the authentication hint. The sentence itself belongs to the
/// selector (EB T031), so the preset carries the key and the UI carries copy.
#[allow(dead_code)] // the selector (EB T031) is the first non-test caller
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum AuthHint {
    GooseProviderConfig,
    ClaudeLogin,
    CodexAppServer,
    GeminiLogin,
}

impl AuthHint {
    #[allow(dead_code)] // the selector (EB T031) is the first non-test caller
    pub fn id(self) -> &'static str {
        match self {
            AuthHint::GooseProviderConfig => "goose-provider-config",
            AuthHint::ClaudeLogin => "claude-login",
            AuthHint::CodexAppServer => "codex-app-server",
            AuthHint::GeminiLogin => "gemini-login",
        }
    }
}

/// One read-only preset row. Field order matches the TS type. `Serialize` so
/// the secret sweep can scan every field, including any added later.
#[allow(dead_code)] // the selector (EB T031) is the first non-test caller
#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct BackendPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub command: &'static str,
    pub args: &'static [&'static str],
    /// Verified on 2026-12-09, or `USER_INSTALLED_VERSION`.
    pub verified_version: &'static str,
    /// Minimum version the discovery catalog requires (empty when unverified).
    pub min_version: &'static str,
    pub surface: &'static str,
    pub verified_status: &'static str,
    pub verified_at: &'static str,
    pub dependencies: &'static [Dependency],
    pub source_url: &'static str,
    pub auth_hint: AuthHint,
}

#[allow(dead_code)] // the selector (EB T031) is the first non-test caller
pub const BACKEND_PRESETS: [BackendPreset; 4] = [
    BackendPreset {
        id: "goose",
        label: "Goose",
        command: "goose",
        args: &["acp"],
        // Pins the tag link below from the in-repo patch pin
        // `patches/goose/README.md` (tag v1.62.0).
        verified_version: "v1.62.0",
        min_version: "v1.62.0",
        surface: "structured",
        verified_status: "verified",
        verified_at: "2026-12-10",
        dependencies: &[Dependency::Goose],
        source_url: "https://github.com/aaif-goose/goose/tree/v1.62.0",
        auth_hint: AuthHint::GooseProviderConfig,
    },
    BackendPreset {
        id: "claude-code",
        label: "Claude Code",
        command: "npx",
        args: &["-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
        verified_version: "0.116.0",
        min_version: "0.116.0",
        surface: "structured",
        verified_status: "verified",
        verified_at: "2026-12-10",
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
        min_version: "2.13.0",
        surface: "structured",
        verified_status: "verified",
        verified_at: "2026-12-10",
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
        min_version: "",
        surface: "structured",
        verified_status: "user-installed",
        verified_at: "2026-12-09",
        dependencies: &[Dependency::Gemini],
        source_url: "https://geminicli.com/docs/cli/acp-mode",
        auth_hint: AuthHint::GeminiLogin,
    },
];

/// The preset with this id, or `None` for anything that is not built in.
#[allow(dead_code)] // the selector (EB T031) is the first non-test caller
pub fn preset(id: &str) -> Option<&'static BackendPreset> {
    BACKEND_PRESETS.iter().find(|preset| preset.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TS_TABLE: &str = include_str!("../../../../ui/src/backendPresets.ts");

    /// `@agentclientprotocol/<name>@<semver>` — the pin form npx presets use,
    /// split into the package and the version it pins.
    fn pinned_package(argument: &str) -> Option<(&str, &str)> {
        let (package, version) = argument.rsplit_once('@')?;
        if !package.starts_with("@agentclientprotocol/") {
            return None;
        }
        let numeric = version.split('.').count() == 3
            && version
                .split('.')
                .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
        numeric.then_some((package, version))
    }

    /// The package each npx preset must launch, written out here rather than
    /// derived from the table under test: swapping two package strings has to
    /// fail, and a new npx row has to declare its package.
    fn expected_npx_package(id: &str) -> Option<&'static str> {
        match id {
            "claude-code" => Some("@agentclientprotocol/claude-agent-acp"),
            "codex" => Some("@agentclientprotocol/codex-acp"),
            _ => None,
        }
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
            let expected = expected_npx_package(preset.id)
                .unwrap_or_else(|| panic!("{} needs an expected npx package", preset.id));
            let pin = format!("{expected}@{}", preset.verified_version);
            let pinned: Vec<&str> = preset
                .args
                .iter()
                .copied()
                .filter(|argument| pinned_package(argument).is_some())
                .collect();
            assert_eq!(pinned.as_slice(), [pin.as_str()], "{}", preset.id);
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
            // Serializes the whole row, like the TS suite's `JSON.stringify`,
            // so a field added later is swept without touching this test.
            let serialized = serde_json::to_string(preset).expect("preset serializes");
            let lower = serialized.to_ascii_lowercase();
            for forbidden in ["zoder_", "secret", "token", "api_key", "apikey", "password"] {
                assert!(
                    !lower.contains(forbidden),
                    "{} carries {forbidden}",
                    preset.id
                );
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

    /// The two tables are hand-mirrored; this is a presence check over the
    /// fields listed below, not a positional diff, so a value moved between two
    /// presets would still pass. Keeping both tables this short is the real
    /// guard.
    #[test]
    fn rust_rows_still_appear_in_the_typescript_table() {
        for preset in &BACKEND_PRESETS {
            assert!(
                TS_TABLE.contains(&format!("id: \"{}\"", preset.id)),
                "{} is missing from backendPresets.ts",
                preset.id
            );
            assert!(
                TS_TABLE.contains(&format!("label: \"{}\"", preset.label)),
                "{} label drifted",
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
            assert!(
                TS_TABLE.contains(&format!("authHint: \"{}\"", preset.auth_hint.id())),
                "{} auth hint drifted",
                preset.id
            );
        }
    }
}
