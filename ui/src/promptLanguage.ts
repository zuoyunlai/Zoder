import type { Language } from "./i18n";

export type PromptLanguage = "off" | "ui" | "zh" | "en";

export type SystemPromptTransport = "goose" | "standard";

/**
 * Build the system-prompt addendum for the chosen language. Returns `null`
 * when the preference is off. The instructions are sent to the model, never
 * rendered in the UI, so they stay in English.
 */
export function promptLanguageInstruction(
  preference: PromptLanguage,
  uiLanguage: Language,
): string | null {
  const language =
    preference === "ui"
      ? uiLanguage
      : preference === "off"
        ? null
        : preference;
  if (language === "zh") {
    return "Always think and respond in Chinese (Simplified).";
  }
  if (language === "en") {
    return "Always think and respond in English.";
  }
  return null;
}

/**
 * Which session-prompt mechanism this backend advertises:
 * - `goose`: the bundled `_goose/unstable/session/system-prompt/set` method,
 *   detected by the goose capability marker rather than the agent name.
 * - `standard`: `sessionCapabilities.systemPrompt` (Claude Code / Codex ACP
 *   adapters accept `systemPrompt` on `session/new` and `session/load`).
 * - `null`: no declared support.
 */
export function systemPromptTransport(
  capabilities: unknown,
): SystemPromptTransport | null {
  if (!capabilities || typeof capabilities !== "object") return null;
  const record = capabilities as Record<string, unknown>;
  const meta = record._meta;
  if (
    meta &&
    typeof meta === "object" &&
    (meta as Record<string, unknown>).goose != null
  ) {
    return "goose";
  }
  const sessionCaps = record.sessionCapabilities;
  if (
    sessionCaps &&
    typeof sessionCaps === "object" &&
    (sessionCaps as Record<string, unknown>).systemPrompt != null
  ) {
    return "standard";
  }
  return null;
}
