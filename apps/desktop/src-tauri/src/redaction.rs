use regex::Regex;
use std::sync::LazyLock;

static DEFAULT_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"sk-ant-[A-Za-z0-9_-]{20,}",
        r"(?:sk|rk)_live_[A-Za-z0-9]{20,}",
        r"sk-[A-Za-z0-9_-]{20,}",
        r"AIza[0-9A-Za-z_-]{30,}",
        r"(?:AKIA|ASIA)[0-9A-Z]{16}",
        r"github_pat_[A-Za-z0-9_]{20,}",
        r"gh[pousr]_[A-Za-z0-9]{30,}",
        r"xox[baprs]-[A-Za-z0-9-]{10,}",
        r"xapp-[A-Za-z0-9-]{10,}",
        r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
    ]
    .iter()
    .map(|pattern| Regex::new(pattern).expect("valid redaction pattern"))
    .collect()
});

pub fn default_patterns() -> &'static [Regex] {
    &DEFAULT_PATTERNS
}

pub fn redact(text: &str) -> String {
    redact_with(default_patterns(), text)
}

/// Cheap pre-filter used by the ACP bridge on every upstream frame to the UI.
/// A secret token format must be present before the regex pass runs, so the
/// common plain frame only pays a few `contains` checks (ADR 0008).
pub fn redact_if_secret(text: &str) -> std::borrow::Cow<'_, str> {
    const HINTS: [&str; 14] = [
        "sk-",
        "AIza",
        "AKIA",
        "ASIA",
        "github_pat_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "xox",
        "xapp-",
        "_live_",
        "eyJ",
    ];
    if HINTS.iter().any(|hint| text.contains(hint)) {
        std::borrow::Cow::Owned(redact(text))
    } else {
        std::borrow::Cow::Borrowed(text)
    }
}

pub fn redact_with(patterns: &[Regex], text: &str) -> String {
    let mut output = text.to_string();
    for pattern in patterns {
        output = pattern
            .replace_all(&output, |captures: &regex::Captures<'_>| {
                "*".repeat(captures[0].len())
            })
            .into_owned();
    }
    output
}

#[cfg(test)]
mod tests {
    use super::{redact, redact_if_secret, redact_with};
    use regex::Regex;

    const TOKENS: &[&str] = &[
        "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        "sk-AbCdEfGhIjKlMnOpQrStUvWxYz012345",
        "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345",
        "AIzaSyA1234567890abcdefghijklmnopqrstu",
        "AKIAIOSFODNN7EXAMPLE",
        "ghp_1234567890abcdefghijklmnopqrstuvwxyz",
        "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz",
        "sk_live_1234567890abcdefghij",
        "xoxb-1234567890-abcdefghij",
        "xapp-1234567890-abcdefghij",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ];

    #[test]
    fn masks_each_builtin_token_with_equal_length_stars() {
        for token in TOKENS {
            let output = redact(&format!("before {token} after"));
            assert!(!output.contains(token), "token leaked: {output}");
            assert!(
                output.contains(&"*".repeat(token.len())),
                "wrong mask for {token}: {output}"
            );
        }
    }

    #[test]
    fn leaves_identifiers_phones_and_paths_alone() {
        let text = "uuid 123e4567-e89b-12d3-a456-426614174000 phone 13800138000 path C:\\work\\src\\main.ts commit 0123456789abcdef0123456789abcdef01234567 任务描述";
        assert_eq!(redact(text), text);
    }

    #[test]
    fn masks_several_tokens_in_one_string() {
        let output = redact(&format!("{} and {}", TOKENS[0], TOKENS[4]));
        assert!(!output.contains(TOKENS[0]), "{output}");
        assert!(!output.contains(TOKENS[4]), "{output}");
    }

    #[test]
    fn redact_if_secret_only_allocates_for_token_like_input() {
        let plain = "{\"method\":\"session/update\",\"params\":{\"text\":\"hello\"}}";
        assert!(matches!(
            redact_if_secret(plain),
            std::borrow::Cow::Borrowed(_)
        ));
        let secret = format!("{{\"text\":\"{}\"}}", TOKENS[0]);
        let masked = redact_if_secret(&secret);
        assert!(matches!(masked, std::borrow::Cow::Owned(_)));
        assert!(!masked.contains(TOKENS[0]));
        assert!(masked.contains(&"*".repeat(TOKENS[0].len())));
    }

    #[test]
    fn custom_patterns_are_applied() {
        let pattern = Regex::new(r"secret-[0-9]{4}").unwrap();
        assert_eq!(
            redact_with(&[pattern], "value secret-1234 end"),
            "value *********** end"
        );
    }

    #[test]
    fn redacts_100kb_quickly() {
        let chunk = "key=ghp_1234567890abcdefghijklmnopqrstuvwxyz path=/tmp/a plain text\n";
        let text = chunk.repeat(100 * 1024 / chunk.len() + 1);
        assert!(text.len() >= 100 * 1024);

        let started = std::time::Instant::now();
        let output = redact(&text);
        let elapsed = started.elapsed();

        assert!(output.contains(&"*".repeat(40)));
        assert!(
            elapsed < std::time::Duration::from_millis(100),
            "redacting 100 KB took {elapsed:?}"
        );
    }
}
