use crate::redaction::redact;

pub fn format_line(scope: &str, message: &str) -> String {
    format!("[zoder:{scope}] {}", redact(message))
}

pub fn error(scope: &str, message: &str) {
    eprintln!("{}", format_line(scope, message));
}

pub fn info(scope: &str, message: &str) {
    eprintln!("{}", format_line(scope, message));
}

#[macro_export]
macro_rules! log_info {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::info($scope, &format!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_error {
    ($scope:expr, $($arg:tt)*) => {
        $crate::logging::error($scope, &format!($($arg)*))
    };
}

#[cfg(test)]
mod tests {
    use super::format_line;

    #[test]
    fn prefixes_the_scope() {
        assert_eq!(
            format_line("acp-proxy", "connection failed"),
            "[zoder:acp-proxy] connection failed"
        );
    }

    #[test]
    fn redacts_tokens_in_the_message() {
        let output = format_line(
            "goose",
            "env GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
        );
        assert!(!output.contains("ghp_1234567890abcdefghijklmnopqrstuvwxyz"));
        assert!(output.contains(&"*".repeat(40)));
    }
}
