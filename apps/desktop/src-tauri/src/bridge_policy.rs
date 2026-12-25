//! Bridge-layer permission policy hint (ADR 0008 / R3-3).
//!
//! The bridge sees every `session/request_permission` request from external
//! backends, which do not inherit Zoder's goose command policy. This module
//! adds a non-blocking warning annotation under `params._meta.zoder.bridgePolicy`
//! when a shell tool call matches a conservative built-in high-risk command
//! pattern. It never answers the request and never changes the user's options;
//! blocking was deliberately not enabled first because external backends have
//! no equivalent policy-confirmation path and a false positive would remove the
//! user's ability to approve a legitimate command.

use serde_json::{json, Value};

pub const NOTICE_KEY: &str = "bridgePolicy";
const MAX_MATCHED_CHARS: usize = 64;

fn split_tokens(command: &str) -> Vec<String> {
    command
        .split(|character: char| {
            character.is_whitespace()
                || matches!(character, ';' | '&' | '|' | '(' | ')' | '`' | '$')
        })
        .map(|token| token.trim_matches(|character| character == '"' || character == '\''))
        .filter(|token| !token.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn extract_command(raw: &Value) -> Option<String> {
    match raw {
        Value::String(text) => Some(text.clone()),
        Value::Array(items) => {
            let parts: Vec<&str> = items
                .iter()
                .filter_map(|item| item.as_str())
                .filter(|part| !part.is_empty())
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(" "))
            }
        }
        Value::Object(map) => {
            for key in ["command", "cmd", "argv", "args"] {
                if let Some(value) = map.get(key) {
                    if let Some(command) = extract_command(value) {
                        return Some(command);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn dangerous_reason(tokens: &[String]) -> Option<&'static str> {
    let first = tokens.first()?.trim_end_matches(".exe");
    const DIRECT: [&str; 18] = [
        "rm",
        "rmdir",
        "del",
        "erase",
        "format",
        "diskpart",
        "shutdown",
        "restart-computer",
        "stop-computer",
        "cipher",
        "cscript",
        "wscript",
        "msiexec",
        "installutil",
        "csc",
        "ri",
        "clc",
        "takeown",
    ];
    if DIRECT.contains(&first) {
        return Some("destructive-command");
    }
    let has = |flag: &str| tokens.iter().skip(1).any(|token| token == flag);
    if first == "robocopy" && has("/mir") {
        return Some("destructive-command");
    }
    if first == "git" {
        if has("push") && (has("-f") || has("--force") || has("--force-with-lease")) {
            return Some("destructive-command");
        }
        if has("reset") && has("--hard") {
            return Some("destructive-command");
        }
        if has("clean") && (has("-f") || has("-fd") || has("-fdx") || has("-x")) {
            return Some("destructive-command");
        }
        if has("restore") && has(".") {
            return Some("destructive-command");
        }
        if has("checkout") && has("--") {
            return Some("destructive-command");
        }
        if has("stash") && (has("drop") || has("clear")) {
            return Some("destructive-command");
        }
        if has("branch") && has("-d") {
            return Some("destructive-command");
        }
    }
    if first == "find" && (has("-exec") || has("-execdir")) {
        return Some("destructive-command");
    }
    None
}

fn command_for_request(value: &Value) -> Option<String> {
    let tool = value.pointer("/params/toolCall")?;
    if tool.get("kind").and_then(Value::as_str) != Some("execute") {
        return None;
    }
    extract_command(tool.get("rawInput")?)
}

/// Adds `params._meta.zoder.bridgePolicy` to a `session/request_permission`
/// request line when it carries a high-risk shell command. Returns `None` when
/// the line is not a matching request or already carries the annotation, so
/// ordinary traffic pays only a substring check.
pub fn annotate_permission_request(text: &str) -> Option<String> {
    if !text.contains("session/request_permission") {
        return None;
    }
    let mut value: Value = serde_json::from_str(text).ok()?;
    if value.get("method").and_then(Value::as_str) != Some("session/request_permission") {
        return None;
    }
    let command = command_for_request(&value)?;
    let tokens = split_tokens(&command);
    let reason = dangerous_reason(&tokens)?;
    let matched: String = tokens
        .first()
        .map(|token| token.chars().take(MAX_MATCHED_CHARS).collect())
        .unwrap_or_default();
    let params = value.get_mut("params")?.as_object_mut()?;
    let meta = params.entry("_meta").or_insert_with(|| json!({}));
    if !meta.is_object() {
        *meta = json!({});
    }
    let zoder = meta
        .as_object_mut()?
        .entry("zoder")
        .or_insert_with(|| json!({}));
    if !zoder.is_object() {
        *zoder = json!({});
    }
    let zoder = zoder.as_object_mut()?;
    if zoder.contains_key(NOTICE_KEY) {
        return None;
    }
    zoder.insert(
        NOTICE_KEY.to_string(),
        json!({
            "level": "warning",
            "reason": reason,
            "matched": matched,
        }),
    );
    serde_json::to_string(&value).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(kind: &str, raw: Value) -> String {
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "session/request_permission",
            "params": {
                "sessionId": "s1",
                "toolCall": { "toolCallId": "t1", "title": "shell", "kind": kind, "rawInput": raw },
                "options": [
                    { "optionId": "allow_once", "name": "Allow", "kind": "allow_once" },
                    { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" }
                ]
            }
        })
        .to_string()
    }

    #[test]
    fn annotates_high_risk_shell_requests_without_removing_existing_meta() {
        let line = json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "session/request_permission",
            "params": {
                "sessionId": "s1",
                "_meta": { "zoder": { "threadId": "th-1" } },
                "toolCall": {
                    "toolCallId": "t1",
                    "title": "run",
                    "kind": "execute",
                    "rawInput": { "command": "git push --force origin main" }
                },
                "options": [{ "optionId": "allow_once", "name": "Allow", "kind": "allow_once" }]
            }
        })
        .to_string();
        let annotated = annotate_permission_request(&line).expect("annotated");
        let parsed: Value = serde_json::from_str(&annotated).unwrap();
        let notice = &parsed["params"]["_meta"]["zoder"]["bridgePolicy"];
        assert_eq!(notice["reason"], "destructive-command");
        assert_eq!(notice["matched"], "git");
        assert_eq!(
            parsed["params"]["_meta"]["zoder"]["threadId"], "th-1",
            "existing zoder metadata must survive"
        );
        // Idempotent: an already annotated request is not changed again.
        assert!(annotate_permission_request(&annotated).is_none());
    }

    #[test]
    fn ignores_safe_commands_non_execute_tools_and_other_methods() {
        assert!(annotate_permission_request(&request(
            "execute",
            json!({"command": "echo hello && ls"})
        ))
        .is_none());
        assert!(annotate_permission_request(&request(
            "execute",
            json!({"command": "find . -exec rm {} +"})
        ))
        .is_some());
        assert!(
            annotate_permission_request(&request("read", json!({"command": "rm -rf /"}))).is_none()
        );
        assert!(annotate_permission_request(
            r#"{"jsonrpc":"2.0","id":1,"method":"session/update","params":{}}"#
        )
        .is_none());
        assert!(annotate_permission_request("not json").is_none());
    }
}
