export interface ModelMetadata {
  contextLimit: number;
  family: string;
  badge: string;
  tone: string;
}

interface MetadataEntry {
  match: string;
  contextLimit: number;
  family: string;
  badge: string;
  tone: string;
}

// Facts bundled for offline use; users can always override the field. Badges
// are self-authored letters, not vendor artwork, so no icon license applies.
const CLAUDE = {
  family: "Claude",
  badge: "C",
  tone: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
};
const GPT = {
  family: "GPT",
  badge: "G",
  tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
};
const GEMINI = {
  family: "Gemini",
  badge: "G",
  tone: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
};
const DEEPSEEK = {
  family: "DeepSeek",
  badge: "DS",
  tone: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
};
const QWEN = {
  family: "Qwen",
  badge: "Q",
  tone: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
};
const GLM = {
  family: "GLM",
  badge: "GLM",
  tone: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
};
const KIMI = {
  family: "Kimi",
  badge: "K",
  tone: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
};
const DOUBAO = {
  family: "Doubao",
  badge: "D",
  tone: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};
const MINIMAX = {
  family: "MiniMax",
  badge: "M",
  tone: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
};

const MODEL_METADATA: readonly MetadataEntry[] = [
  { match: "claude-opus-5", contextLimit: 200_000, ...CLAUDE },
  { match: "claude-sonnet-5", contextLimit: 200_000, ...CLAUDE },
  { match: "claude-haiku-5", contextLimit: 200_000, ...CLAUDE },
  { match: "claude-3-5-sonnet", contextLimit: 200_000, ...CLAUDE },
  { match: "gpt-4.1", contextLimit: 1_047_576, ...GPT },
  { match: "gpt-4o", contextLimit: 128_000, ...GPT },
  { match: "gpt-5", contextLimit: 400_000, ...GPT },
  { match: "o3", contextLimit: 200_000, ...GPT },
  { match: "gemini-2.5-pro", contextLimit: 1_048_576, ...GEMINI },
  { match: "gemini-2.5-flash", contextLimit: 1_048_576, ...GEMINI },
  { match: "deepseek-flash", contextLimit: 1_048_576, ...DEEPSEEK },
  { match: "deepseek-v4-pro", contextLimit: 1_048_576, ...DEEPSEEK },
  { match: "qwen-max", contextLimit: 131_072, ...QWEN },
  { match: "qwen-plus", contextLimit: 131_072, ...QWEN },
  { match: "qwen3", contextLimit: 131_072, ...QWEN },
  { match: "glm-4.5", contextLimit: 131_072, ...GLM },
  { match: "glm-4", contextLimit: 131_072, ...GLM },
  { match: "kimi-k2", contextLimit: 131_072, ...KIMI },
  { match: "moonshot-v1", contextLimit: 128_000, ...KIMI },
  { match: "doubao", contextLimit: 131_072, ...DOUBAO },
  { match: "minimax", contextLimit: 204_800, ...MINIMAX },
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
  if (!best) return null;
  return {
    contextLimit: best.contextLimit,
    family: best.family,
    badge: best.badge,
    tone: best.tone,
  };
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
