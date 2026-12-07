import { describe, expect, it } from "vitest";
import { redactText } from "./redaction";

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
