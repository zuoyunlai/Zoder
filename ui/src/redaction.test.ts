import { describe, expect, it } from "vitest";
import { redactErrorDetails, redactText } from "./redaction";

const cases: Array<[string, string]> = [
  ["anthropic", "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"],
  ["openai", "sk-AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
  ["openai-project", "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
  ["google", "AIzaSyA1234567890abcdefghijklmnopqrstu"],
  ["aws", "AKIAIOSFODNN7EXAMPLE"],
  ["github", "ghp_1234567890abcdefghijklmnopqrstuvwxyz"],
  [
    "github-pat",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz",
  ],
  ["stripe", "sk_live_1234567890abcdefghij"],
  ["slack", "xoxb-1234567890-abcdefghij"],
  ["slack-app", "xapp-1234567890-abcdefghij"],
  [
    "jwt",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ],
];

describe("redactText", () => {
  it("masks every built-in token type with equal-length stars", () => {
    for (const [name, token] of cases) {
      const output = redactText(`before ${token} after`);
      expect(output, name).not.toContain(token);
      expect(output, name).toContain("*".repeat(token.length));
    }
  });

  it("leaves identifiers, phones and paths alone", () => {
    const text =
      "uuid 123e4567-e89b-12d3-a456-426614174000 phone 13800138000 path C:\\work\\src\\main.ts 任务描述";
    expect(redactText(text)).toBe(text);
  });

  it("masks several tokens in one string", () => {
    const output = redactText(`${cases[0][1]} and ${cases[4][1]}`);
    expect(output).not.toContain(cases[0][1]);
    expect(output).not.toContain(cases[4][1]);
  });

  it("redacts 100 KB quickly", () => {
    const chunk =
      "key=ghp_1234567890abcdefghijklmnopqrstuvwxyz path=/tmp/a plain text\n";
    const text = chunk.repeat(Math.ceil((100 * 1024) / chunk.length));

    const started = performance.now();
    const output = redactText(text);
    const elapsed = performance.now() - started;

    expect(output).toContain("*".repeat(40));
    expect(elapsed).toBeLessThan(100);
  });
});

/**
 * `redactErrorDetails` is the last-mile filter for backend error text that reaches the
 * screen or the clipboard (NFR-005). Both sides have to be pinned: credential-shaped input
 * must be eaten by one of the three rules, and ordinary diagnostics must arrive unchanged.
 * The second side is the one a filter can silently violate, so each case below states the
 * exact expected string instead of only checking for absence.
 */
describe("redactErrorDetails", () => {
  it("drops the whole line that names a passphrase, keeps the lines beside it", () => {
    const output = redactErrorDetails(
      [
        "Connection timed out during banner exchange",
        'Load key "/home/deploy/.ssh/deploy_key": incorrect passphrase supplied',
        "Enter passphrase for key '/home/deploy/.ssh/deploy_key':",
      ].join("\n"),
    );
    expect(output).toBe("Connection timed out during banner exchange");
  });

  it("masks a credential value and keeps the diagnostic that carries it", () => {
    expect(
      redactErrorDetails("bootstrap refused: credential=AbC123def456 retry in 30s"),
    ).toBe("bootstrap refused: credential=*** retry in 30s");
    expect(
      redactErrorDetails('engine returned "token: zzz-keep-me" at stage 4'),
    ).toBe('engine returned "token: ***" at stage 4');
  });

  it("masks paths that point at key material, in both path shapes", () => {
    expect(redactErrorDetails("Could not stat /home/deploy/.ssh/deploy_key")).toBe(
      "Could not stat ***",
    );
    expect(redactErrorDetails("unable to read C:\\Users\\ops\\id_rsa for host pinning")).toBe(
      "unable to read *** for host pinning",
    );
    expect(redactErrorDetails("failed to parse server.pem")).toBe("failed to parse ***");
  });

  it("leaves benign diagnostics byte-identical", () => {
    const benign = [
      'reason: "握手失败"',
      "Some unexpected SSH error",
      "Connection closed by 10.0.0.8 port 22",
      "workspace /srv/projects/app is browse-only",
    ].join("\n");
    expect(redactErrorDetails(benign)).toBe(benign);
  });

  it("returns an empty string when no line survives, so callers keep their own copy", () => {
    expect(redactErrorDetails("Enter passphrase for key '/home/deploy/.ssh/id_rsa':")).toBe("");
    expect(redactErrorDetails("")).toBe("");
  });
});
