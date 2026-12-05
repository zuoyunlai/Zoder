use serde::{Deserialize, Serialize};
use std::path::Path;

const MIN_WIDTH: u32 = 640;
const MIN_HEIGHT: u32 = 480;
const MAX_DIMENSION: u32 = 10000;
const MAX_COORDINATE: i32 = 20000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl WindowState {
    fn is_sane(&self) -> bool {
        (MIN_WIDTH..=MAX_DIMENSION).contains(&self.width)
            && (MIN_HEIGHT..=MAX_DIMENSION).contains(&self.height)
            && self.x.abs() <= MAX_COORDINATE
            && self.y.abs() <= MAX_COORDINATE
    }
}

pub fn load(path: &Path) -> Option<WindowState> {
    let data = std::fs::read(path).ok()?;
    let state: WindowState = serde_json::from_slice(&data).ok()?;
    state.is_sane().then_some(state)
}

pub fn save(path: &Path, state: WindowState) -> std::io::Result<()> {
    let data = serde_json::to_vec(&state)?;
    std::fs::write(path, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file() -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "zoder-window-state-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn round_trips_a_window_state() {
        let path = temp_file();
        let state = WindowState {
            x: 120,
            y: 80,
            width: 1440,
            height: 900,
            maximized: false,
        };

        save(&path, state).unwrap();

        assert_eq!(load(&path), Some(state));
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn ignores_missing_or_invalid_files() {
        assert_eq!(load(Path::new("C:/does/not/exist.json")), None);

        let path = temp_file();
        std::fs::write(&path, b"{ not json").unwrap();
        assert_eq!(load(&path), None);
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn rejects_implausible_dimensions() {
        let path = temp_file();
        let tiny = WindowState {
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            maximized: false,
        };
        save(&path, tiny).unwrap();

        assert_eq!(load(&path), None);
        std::fs::remove_file(path).ok();
    }
}
