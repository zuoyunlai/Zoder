import { createVersionedStorage } from "./settings/schema";

export interface ProviderCapabilities {
  nativeTools: boolean;
  parallelTools: boolean;
  thinking: boolean;
  strictJson: boolean;
}

export interface ProviderReliability {
  timeoutSeconds: number;
  maxRetries: number;
  initialRetryMs: number;
  maxRetryMs: number;
}

export interface ProviderProfile {
  id: string;
  shortName: string;
  displayName: string;
  keyEnv: string;
  capabilities: ProviderCapabilities;
  reliability: ProviderReliability;
  note: string;
}

export const DEFAULT_RELIABILITY: ProviderReliability = {
  timeoutSeconds: 600,
  maxRetries: 3,
  initialRetryMs: 1000,
  maxRetryMs: 30000,
};

export const DEGRADATION_LADDER = [
  "严格 JSON 参数",
  "参数自动修复",
  "单工具/轮",
  "纯文本兜底",
];

export const PROVIDERS: ProviderProfile[] = [
  {
    id: "zoder-deepseek",
    shortName: "deepseek",
    displayName: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: true,
      strictJson: false,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "推理模型的工具调用需单独验证",
  },
  {
    id: "zoder-qwen",
    shortName: "qwen",
    displayName: "通义千问",
    keyEnv: "DASHSCOPE_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "工具调用稳定性待评测",
  },
  {
    id: "zoder-glm",
    shortName: "glm",
    displayName: "智谱 GLM",
    keyEnv: "ZHIPU_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "工具调用稳定性待评测",
  },
  {
    id: "zoder-kimi",
    shortName: "kimi",
    displayName: "Kimi",
    keyEnv: "MOONSHOT_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "长上下文与工具调用待评测",
  },
  {
    id: "zoder-doubao",
    shortName: "doubao",
    displayName: "豆包（火山方舟）",
    keyEnv: "ARK_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "模型名需填写方舟接入点 ID",
  },
  {
    id: "zoder-minimax",
    shortName: "minimax",
    displayName: "MiniMax（编程套餐）",
    keyEnv: "MINIMAX_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: true,
      strictJson: true,
    },
    reliability: DEFAULT_RELIABILITY,
    note: "使用 M Plan 订阅 Key（sk-cp-），国内 OpenAI 兼容端点",
  },
];

export function providerById(id: string): ProviderProfile | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}

export function providerByShortName(
  shortName: string,
): ProviderProfile | undefined {
  return PROVIDERS.find((provider) => provider.shortName === shortName);
}

const PROVIDER_STORAGE_KEY = "zoder.provider";
const MODEL_STORAGE_KEY = "zoder.lastModels";
const LEGACY_MODEL_STORAGE_PREFIX = "zoder.model.";

function parseModelMap(
  value: unknown,
): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const map: Record<string, string> = {};
  for (const [provider, model] of Object.entries(value)) {
    if (typeof model === "string") map[provider] = model;
  }
  return map;
}

const modelStorage = createVersionedStorage<Record<string, string>>({
  key: MODEL_STORAGE_KEY,
  version: 1,
  empty: () => ({}),
  parse: parseModelMap,
});

export function loadLastModel(providerId: string): string | null {
  if (!providerId) return null;
  const models = modelStorage.load();
  if (models[providerId]) return models[providerId];
  try {
    const legacy = localStorage.getItem(
      LEGACY_MODEL_STORAGE_PREFIX + providerId,
    );
    if (!legacy) return null;
    models[providerId] = legacy;
    modelStorage.save(models);
    return legacy;
  } catch {
    return null;
  }
}

export function saveLastModel(providerId: string, modelId: string): void {
  if (!providerId) return;
  const models = modelStorage.load();
  models[providerId] = modelId;
  modelStorage.save(models);
  try {
    localStorage.removeItem(LEGACY_MODEL_STORAGE_PREFIX + providerId);
  } catch {
    // Storage may be unavailable; the session still switches.
  }
}

const providerStorage = createVersionedStorage({
  key: PROVIDER_STORAGE_KEY,
  version: 1,
  empty: () => "",
  parse: (value) => (typeof value === "string" ? value : undefined),
});

export function loadLastProvider(fallback = ""): string {
  return providerStorage.load() || fallback;
}

export function saveLastProvider(providerId: string): void {
  providerStorage.save(providerId);
}

/** Only offer providers present in Model Settings, plus the current one. */
export function visibleProviderOptions<T extends { value: string }>(
  options: T[],
  configured: Set<string> | null,
  current?: string,
): T[] {
  if (configured === null) return options;
  return options.filter(
    (option) => configured.has(option.value) || option.value === current,
  );
}
