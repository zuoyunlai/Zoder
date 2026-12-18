import { redactText } from "../redaction";

export function uniqueId(prefix: string): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return `${prefix}-${cryptoApi.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function formatDetails(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 2000
      ? `${redactText(text.slice(0, 2000))}…`
      : redactText(text);
  } catch {
    return redactText(String(value).slice(0, 2000));
  }
}

export function textFromToolCallContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const entry = block as { type?: unknown; content?: unknown };
      if (entry.type !== "content") return "";
      if (!entry.content || typeof entry.content !== "object") return "";
      const inner = entry.content as { type?: unknown; text?: unknown };
      return inner.type === "text" && typeof inner.text === "string"
        ? inner.text
        : "";
    })
    .join("\n")
    .trim();
  return text || undefined;
}

export function configOptionsFrom(response: unknown): unknown | null {
  if (
    response &&
    typeof response === "object" &&
    Array.isArray((response as { configOptions?: unknown }).configOptions)
  ) {
    return (response as { configOptions: unknown }).configOptions;
  }
  return null;
}

export function withConfigValue(
  configOptions: unknown,
  configId: string,
  value: string,
): unknown {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((option) =>
    typeof option === "object" &&
    option !== null &&
    (option as { id?: string }).id === configId
      ? { ...option, currentValue: value }
      : option,
  );
}

interface ConfigOptionView {
  currentValue?: string;
  options?: Array<{ value: string }>;
}

function findConfigOption(
  configOptions: unknown,
  configId: string,
): ConfigOptionView | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === configId,
  ) as ConfigOptionView | undefined;
}

export function configValue(
  configOptions: unknown,
  configId: string,
): string | undefined {
  return findConfigOption(configOptions, configId)?.currentValue;
}

export function modelAvailable(configOptions: unknown, modelId: string): boolean {
  return (
    findConfigOption(configOptions, "model")?.options?.some(
      (option) => option.value === modelId,
    ) ?? false
  );
}
