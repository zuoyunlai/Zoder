//! Zoder-shipped methodology skills, delivered as ordinary goose global skills.
//!
//! The seven skills used to live in goose as compiled built-ins (patches
//! 0054/0056/0058/0059/0064 under `crates/goose/src/skills/builtins/`). They
//! are product content, not engine behaviour, so they now live here and are
//! written into `<goose config>/skills/<name>/SKILL.md` by
//! `goose::prepare_goose_home`. goose discovers `Paths::config_dir()/skills`
//! as a global skill root, so no goose patch is needed to ship them.
//!
//! Ownership rule: a file is only replaced when it is absent or still byte-for-
//! byte what Zoder last wrote (tracked in `.zoder-manifest.json`). A skill the
//! user edited (or created themselves) is left alone.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// `(name, contents)`. `name` is both the directory and the frontmatter name.
pub const BUNDLED_SKILLS: [(&str, &str); 7] = [
    ("brainstorm", include_str!("../skills/brainstorm.md")),
    ("companion", include_str!("../skills/companion.md")),
    ("debug", include_str!("../skills/debug.md")),
    ("plan", include_str!("../skills/plan.md")),
    ("sdd", include_str!("../skills/sdd.md")),
    ("tdd", include_str!("../skills/tdd.md")),
    ("verify", include_str!("../skills/verify.md")),
];

const MANIFEST_NAME: &str = ".zoder-manifest.json";

#[derive(Default, Serialize, Deserialize)]
struct Manifest {
    #[serde(default)]
    files: BTreeMap<String, String>,
}

fn manifest_path(skills_dir: &Path) -> std::path::PathBuf {
    skills_dir.join(MANIFEST_NAME)
}

fn read_manifest(skills_dir: &Path) -> Manifest {
    fs::read_to_string(manifest_path(skills_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Write the bundled methodology skills into `<config_dir>/skills`.
pub fn sync_bundled_skills(config_dir: &Path) -> io::Result<()> {
    sync_with(config_dir, &BUNDLED_SKILLS)
}

fn sync_with(config_dir: &Path, skills: &[(&str, &str)]) -> io::Result<()> {
    let skills_dir = config_dir.join("skills");
    fs::create_dir_all(&skills_dir)?;
    let manifest_file = manifest_path(&skills_dir);
    let mut manifest = read_manifest(&skills_dir);
    let before = manifest.files.clone();

    for (name, content) in skills {
        let dir = skills_dir.join(name);
        let path = dir.join("SKILL.md");
        let bytes = content.as_bytes();
        let existing = fs::read(&path).ok();
        let previous = manifest.files.get(*name).cloned();
        let new_hash = crate::backend_profile::sha256_hex(bytes);
        let should_write = match (&existing, &previous) {
            // Absent: first install, or the user deleted it and Zoder restores it.
            (None, _) => true,
            // Present and recorded by us: only rewrite while it is unchanged
            // since our last write (or already the new bytes).
            (Some(current), Some(last)) => {
                crate::backend_profile::sha256_hex(current) == *last || current == bytes
            }
            // Present, never recorded by us: adopt only if it is exactly our content.
            (Some(current), None) => current == bytes,
        };
        if !should_write {
            continue;
        }
        if existing.as_deref() != Some(bytes) {
            fs::create_dir_all(&dir)?;
            crate::fsutil::atomic_write(&path, bytes)?;
        }
        manifest.files.insert(name.to_string(), new_hash);
    }

    if manifest.files != before || !manifest_file.exists() {
        let text = serde_json::to_string_pretty(&manifest)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        crate::fsutil::atomic_write(&manifest_file, format!("{text}\n").as_bytes())?;
    }
    Ok(())
}

/// Copy the bundled skills into a probe workspace's `.agents/skills`.
///
/// Skill probes run with `GOOSE_DISABLE_GLOBAL_SKILLS=1` so user-level skills
/// do not skew the test. That switch also hides the app-managed global skills,
/// so the probe workspace gets its own project-level copy; `skip` is the
/// directory name of the draft skill under test and is never overwritten.
pub fn write_probe_pack(workspace: &Path, skip: &str) -> io::Result<()> {
    let root = workspace.join(".agents").join("skills");
    for (name, content) in BUNDLED_SKILLS {
        if name == skip {
            continue;
        }
        let dir = root.join(name);
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("SKILL.md"), content.as_bytes())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zoder-skill-pack-{label}-{}",
            crate::goose::generate_token()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_all_bundled_skills_and_manifest() {
        let config = temp_dir("write");
        sync_bundled_skills(&config).unwrap();
        for (name, content) in BUNDLED_SKILLS {
            let text = fs::read_to_string(config.join("skills").join(name).join("SKILL.md"))
                .unwrap_or_else(|error| panic!("{name}: {error}"));
            assert_eq!(text, content);
        }
        let manifest: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(config.join("skills").join(MANIFEST_NAME)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            manifest["files"].as_object().unwrap().len(),
            BUNDLED_SKILLS.len()
        );
        let _ = fs::remove_dir_all(&config);
    }

    #[test]
    fn re_prepare_is_idempotent_and_updates_untouched_content() {
        let config = temp_dir("upgrade");
        sync_with(&config, &[("plan", "v1")]).unwrap();
        let path = config.join("skills").join("plan").join("SKILL.md");
        assert_eq!(fs::read_to_string(&path).unwrap(), "v1");
        // Second run with new shipped content: file was untouched -> upgraded.
        sync_with(&config, &[("plan", "v2")]).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "v2");
        // Running the same version again keeps the manifest stable.
        sync_with(&config, &[("plan", "v2")]).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "v2");
        let _ = fs::remove_dir_all(&config);
    }

    #[test]
    fn preserves_user_edited_skill_but_updates_others() {
        let config = temp_dir("edited");
        sync_with(&config, &[("plan", "v1"), ("tdd", "t1")]).unwrap();
        let plan = config.join("skills").join("plan").join("SKILL.md");
        let tdd = config.join("skills").join("tdd").join("SKILL.md");
        fs::write(&plan, "my own plan").unwrap();
        sync_with(&config, &[("plan", "v2"), ("tdd", "t2")]).unwrap();
        assert_eq!(fs::read_to_string(&plan).unwrap(), "my own plan");
        assert_eq!(fs::read_to_string(&tdd).unwrap(), "t2");
        let _ = fs::remove_dir_all(&config);
    }

    #[test]
    fn never_clobbers_a_same_named_user_skill() {
        let config = temp_dir("foreign");
        let path = config.join("skills").join("plan").join("SKILL.md");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "user skill that predates the pack").unwrap();
        sync_with(&config, &[("plan", "v1")]).unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "user skill that predates the pack"
        );
        let _ = fs::remove_dir_all(&config);
    }

    #[test]
    fn probe_pack_writes_skills_and_skips_the_draft() {
        let workspace = temp_dir("probe");
        write_probe_pack(&workspace, "plan").unwrap();
        assert!(!workspace
            .join(".agents")
            .join("skills")
            .join("plan")
            .exists());
        for (name, content) in BUNDLED_SKILLS {
            if name == "plan" {
                continue;
            }
            let text = fs::read_to_string(
                workspace
                    .join(".agents")
                    .join("skills")
                    .join(name)
                    .join("SKILL.md"),
            )
            .unwrap();
            assert_eq!(text, content);
        }
        let _ = fs::remove_dir_all(&workspace);
    }
}
