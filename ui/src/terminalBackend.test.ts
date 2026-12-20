import { describe, expect, it } from "vitest";
import { cleanTerminalOutput, TERMINAL_BACKEND_CAPABILITIES } from "./terminalBackend";

describe("terminal-backed capability tier", () => {
  it("labels structured features unsupported while keeping raw terminal and transcript", () => {
    expect(TERMINAL_BACKEND_CAPABILITIES.tier).toBe("terminal-hosted");
    expect(TERMINAL_BACKEND_CAPABILITIES.structuredAcp).toBe(false);
    expect(TERMINAL_BACKEND_CAPABILITIES.approvalCards).toBe(false);
    expect(TERMINAL_BACKEND_CAPABILITIES.capabilityProbe).toBe(false);
    expect(TERMINAL_BACKEND_CAPABILITIES.toolCards).toBe(false);
    expect(TERMINAL_BACKEND_CAPABILITIES.rawTerminal).toBe(true);
  });

  it("cleans ANSI and terminal control sequences for the transcript", () => {
    expect(cleanTerminalOutput("\u001b[32mhello\u001b[0m\r\nworld\u0007\tx")).toBe(
      "hello\nworld\tx",
    );
  });
});
