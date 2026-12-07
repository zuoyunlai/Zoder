use tauri::Manager;

use crate::redaction::redact;

fn clean_text(value: &str, limit: usize) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .take(limit)
        .collect()
}

fn notification_title(value: &str) -> String {
    let title = clean_text(&redact(value), 64);
    if title.trim().is_empty() {
        "Zoder".to_string()
    } else {
        title
    }
}

fn notification_body(value: &str) -> String {
    clean_text(&redact(value), 256)
}

#[tauri::command]
pub fn notify_turn_done(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    let shown = app
        .notification()
        .builder()
        .title(notification_title(&title))
        .body(notification_body(&body))
        .show()
        .map_err(|error| error.to_string());

    if shown.is_err() {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
    shown
}

#[tauri::command]
pub fn set_window_title(app: tauri::AppHandle, title: String) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&clean_text(&redact(&title), 128));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_and_strips_control_characters() {
        assert_eq!(notification_title("  "), "Zoder");
        assert_eq!(notification_body("ok\u{7}"), "ok");
        assert_eq!(notification_body(&"x".repeat(300)).chars().count(), 256);
        assert_eq!(notification_title(&"t".repeat(100)).chars().count(), 64);
    }

    #[test]
    fn redacts_tokens_in_the_title_and_body() {
        let token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";
        let mask = "*".repeat(token.len());
        assert_eq!(
            notification_title(&format!("审批 {token}")),
            format!("审批 {mask}")
        );
        assert_eq!(
            notification_body(&format!("需要审批：{token}")),
            format!("需要审批：{mask}")
        );
    }
}
