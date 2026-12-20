export type TerminalBackendTier = "terminal-hosted";

export interface TerminalBackendCapabilities {
  tier: TerminalBackendTier;
  structuredAcp: false;
  approvalCards: false;
  capabilityProbe: false;
  toolCards: false;
  rawTerminal: true;
  cleansedTranscript: true;
}

export const TERMINAL_BACKEND_CAPABILITIES: TerminalBackendCapabilities = {
  tier: "terminal-hosted",
  structuredAcp: false,
  approvalCards: false,
  capabilityProbe: false,
  toolCards: false,
  rawTerminal: true,
  cleansedTranscript: true,
};

/** Mirrors apps/desktop/src-tauri/src/terminal_backend.rs clean_terminal_output. */
export function cleanTerminalOutput(raw: string): string {
  let out = "";
  let index = 0;
  while (index < raw.length) {
    const ch = raw[index];
    if (ch === "\u001b") {
      const next = raw[index + 1];
      if (next === "[") {
        index += 2;
        while (index < raw.length) {
          const code = raw.charCodeAt(index);
          index += 1;
          if (code >= 0x40 && code <= 0x7e) break;
        }
        continue;
      }
      if (next === "]") {
        index += 2;
        while (index < raw.length) {
          const code = raw[index];
          index += 1;
          if (code === "\u0007" || code === "\u001b") break;
        }
        continue;
      }
      index += 2;
      continue;
    }
    index += 1;
    if (ch === "\r") continue;
    if (ch === "\b") {
      out = out.slice(0, -1);
      continue;
    }
    if (ch === "\n" || ch === "\t") {
      out += ch;
      continue;
    }
    if (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) continue;
    out += ch;
  }
  return out;
}
