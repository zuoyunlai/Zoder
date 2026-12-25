use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use tauri::WebviewWindow;
use windows_sys::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetSaveFileNameW, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT,
    OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// Only plain ASCII extensions are accepted; anything else falls back to `html`.
fn sanitize_extension(extension: Option<&str>) -> String {
    let cleaned: String = extension
        .unwrap_or("")
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(16)
        .collect();
    if cleaned.is_empty() {
        "html".to_string()
    } else {
        cleaned.to_ascii_lowercase()
    }
}

fn filter_buffer(label: &str, extension: &str) -> Vec<u16> {
    format!("{label}\0*.{extension}\0\0")
        .encode_utf16()
        .collect()
}

fn selected_path(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

#[tauri::command]
pub fn save_file_as(
    window: WebviewWindow,
    default_name: String,
    content: String,
    title: String,
    filter_label: String,
    extension: Option<String>,
) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?;
    let mut file = vec![0u16; 1024];
    let name = wide(&default_name);
    let copy = name.len().min(file.len() - 1);
    file[..copy].copy_from_slice(&name[..copy]);

    let extension_name = sanitize_extension(extension.as_deref());
    let filter = filter_buffer(&filter_label, &extension_name);
    let title = wide(&title);
    let extension = wide(&extension_name);
    let mut options = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner.0,
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: file.as_mut_ptr(),
        nMaxFile: file.len() as u32,
        lpstrTitle: title.as_ptr(),
        Flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        lpstrDefExt: extension.as_ptr(),
        ..Default::default()
    };

    // SAFETY: `options` and every buffer it points at (filter, file, title,
    // extension) live in this function and outlive the modal call.
    let accepted = unsafe { GetSaveFileNameW(&mut options) };
    if accepted == 0 {
        // SAFETY: CommDlgExtendedError takes no arguments and has no preconditions.
        let code = unsafe { CommDlgExtendedError() };
        if code == 0 {
            return Ok(None);
        }
        return Err(format!("save dialog failed ({code})"));
    }

    let path = selected_path(&file);
    // The path is chosen in the OS save dialog, not supplied by the
    // frontend, so it is intentionally outside workspace path validation.
    crate::fsutil::atomic_write(std::path::Path::new(&path), content.as_bytes())
        .map_err(|error| error.to_string())?;
    Ok(Some(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_ends_with_double_nul() {
        let buffer = filter_buffer("HTML 文件", "html");
        assert!(buffer.len() >= 3);
        assert_eq!(&buffer[buffer.len() - 2..], &[0, 0]);
        let text = String::from_utf16_lossy(&buffer);
        assert!(text.contains("HTML 文件"));
        assert!(text.contains("*.html"));
        let json = String::from_utf16_lossy(&filter_buffer("JSON 文件", "json"));
        assert!(json.contains("*.json"));
    }

    #[test]
    fn sanitizes_the_extension_and_defaults_to_html() {
        assert_eq!(sanitize_extension(None), "html");
        assert_eq!(sanitize_extension(Some("")), "html");
        assert_eq!(sanitize_extension(Some(".JSON")), "json");
        assert_eq!(sanitize_extension(Some("../evil")), "evil");
        assert_eq!(sanitize_extension(Some("a/b c")), "abc");
    }

    #[test]
    fn selected_path_stops_at_the_first_nul() {
        let mut buffer = wide("C:\\tmp\\export.html");
        buffer.extend_from_slice(&[b'x' as u16, 0]);
        assert_eq!(selected_path(&buffer), "C:\\tmp\\export.html");
    }
}
