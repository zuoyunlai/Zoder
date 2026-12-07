export interface ModelMetadata {
  contextLimit: number;
}

interface MetadataEntry {
  match: string;
  contextLimit: number;
}

// Facts bundled for offline use; users can always override the field. No
// vendor assets are included, and unknown ids simply stay manual.
const MODEL_METADATA: readonly MetadataEntry[] = [
  { match: "claude-opus-5", contextLimit: 200_000 },
  { match: "claude-sonnet-5", contextLimit: 200_000 },
  { match: "claude-haiku-5", contextLimit: 200_000 },
  { match: "claude-3-5-sonnet", contextLimit: 200_000 },
  { match: "gpt-4.1", contextLimit: 1_047_576 },
  { match: "gpt-4o", contextLimit: 128_000 },
  { match: "gpt-5", contextLimit: 400_000 },
  { match: "o3", contextLimit: 200_000 },
  { match: "gemini-2.5-pro", contextLimit: 1_048_576 },
  { match: "gemini-2.5-flash", contextLimit: 1_048_576 },
  { match: "deepseek-chat", contextLimit: 131_072 },
  { match: "deepseek-reasoner", contextLimit: 131_072 },
  { match: "qwen-max", contextLimit: 131_072 },
  { match: "qwen-plus", contextLimit: 131_072 },
  { match: "qwen3", contextLimit: 131_072 },
  { match: "glm-4.5", contextLimit: 131_072 },
  { match: "glm-4", contextLimit: 131_072 },
  { match: "kimi-k2", contextLimit: 131_072 },
  { match: "moonshot-v1", contextLimit: 128_000 },
  { match: "doubao", contextLimit: 131_072 },
  { match: "minimax", contextLimit: 204_800 },
];

function normalizeModelId(modelId: string): string {
  const lower = modelId.trim().toLowerCase();
  return lower.includes("/")
    ? lower.slice(lower.lastIndexOf("/") + 1)
    : lower;
}

export function lookupModelMetadata(modelId: string): ModelMetadata | null {
  const name = normalizeModelId(modelId);
  if (!name) return null;
  let best: MetadataEntry | null = null;
  for (const entry of MODEL_METADATA) {
    if (
      name.startsWith(entry.match) &&
      (!best || entry.match.length > best.match.length)
    ) {
      best = entry;
    }
  }
  return best ? { contextLimit: best.contextLimit } : null;
}

export function suggestContextLimit(
  currentName: string,
  currentLimit: string,
  nextName: string,
): string {
  const next = lookupModelMetadata(nextName);
  if (!next) return currentLimit;
  const current = lookupModelMetadata(currentName);
  const untouched =
    currentLimit.trim() === "" ||
    (current !== null && currentLimit === String(current.contextLimit));
  return untouched ? String(next.contextLimit) : currentLimit;
}
