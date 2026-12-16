const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{20,}/g,
  /(?:sk|rk)_live_[A-Za-z0-9]{20,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /xapp-[A-Za-z0-9-]{10,}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

export function redactText(text: string): string {
  let output = text;
  for (const pattern of PATTERNS) {
    output = output.replace(pattern, (match) => "*".repeat(match.length));
  }
  return output;
}

/**
 * Lines the SSH/backend layer can echo verbatim and that name credential
 * material outright. `remote_ssh::sanitize_stderr` drops on four keywords only,
 * so this is the same rule expressed independently — a second line of defence,
 * never a replacement for the Rust-side filter (NFR-005).
 */
const SECRET_LINE =
  /(?:\bpassphrase\b|\bpasswd\b|\bpassword\b|\bidentity(?:file)?\b|\bprivate[ _-]?key\b|\bssh-agent\b|\bSSH_AUTH_SOCK\b)/i;

/** `key: value` pairs whose value is the credential itself. */
const SECRET_VALUE =
  /((?:passphrase|passwd|password|secret|token|credential|identity(?:file)?|auth[ _-]?sock|(?:api|access|private|secret|client|session)[ _-]?key))(["']?\s*[:=]\s*)([^\s,;"'`]+)/gi;

/** Filesystem paths that point at key material rather than at diagnostics. */
const KEY_MATERIAL_PATH =
  /(?:[^\s'"`<>|]*[/\\]\.ssh[/\\][^\s'"`<>|]+|[^\s'"`<>|]*[/\\]ssh[/\\][^\s'"`<>|]+|[^\s'"`<>|]*\bid_(?:rsa|dsa|ecdsa|ed25519|ed448|curve25519|sk)\b[^\s'"`<>|]*|[^\s'"`<>|]*\.(?:pem|ppk|key|pfx|p12|kdbx)\b)/gi;

/**
 * Last-mile filter for backend error text that is rendered on screen or handed to
 * the clipboard: banner reasons, classified SSH stderr, and the copy buttons in
 * the settings panels. Upstream sanitising is keyword based and its own comments
 * admit a path can still reach the UI, so nothing may be displayed merely because
 * a Rust command already looked at it.
 *
 * Returns `""` when every line had to be dropped, so the caller falls back to its
 * own localized sentence rather than rendering an empty detail block. Placeholders
 * are non-linguistic (`***`) on purpose: this module must not own user-facing copy.
 */
export function redactErrorDetails(text: string): string {
  if (!text) return "";
  const kept: string[] = [];
  for (const line of redactText(text).split(/\r?\n/)) {
    if (SECRET_LINE.test(line)) continue;
    kept.push(
      line.replace(SECRET_VALUE, (_m, name, sep) => `${name}${sep}***`).replace(
        KEY_MATERIAL_PATH,
        "***",
      ),
    );
  }
  return kept.join("\n").trim();
}
