export interface ProviderCapabilities {
  nativeTools: boolean;
  parallelTools: boolean;
  thinking: boolean;
  strictJson: boolean;
}

export interface ProviderProfile {
  id: string;
  shortName: string;
  displayName: string;
  keyEnv: string;
  capabilities: ProviderCapabilities;
  note: string;
}

export const PROVIDERS: ProviderProfile[] = [
  {
    id: "rustcode-deepseek",
    shortName: "deepseek",
    displayName: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: true,
      strictJson: false,
    },
    note: "推理模型的工具调用需单独验证",
  },
  {
    id: "rustcode-qwen",
    shortName: "qwen",
    displayName: "通义千问",
    keyEnv: "DASHSCOPE_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    note: "工具调用稳定性待评测",
  },
  {
    id: "rustcode-glm",
    shortName: "glm",
    displayName: "智谱 GLM",
    keyEnv: "ZHIPU_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    note: "工具调用稳定性待评测",
  },
  {
    id: "rustcode-kimi",
    shortName: "kimi",
    displayName: "Kimi",
    keyEnv: "MOONSHOT_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    note: "长上下文与工具调用待评测",
  },
  {
    id: "rustcode-doubao",
    shortName: "doubao",
    displayName: "豆包（火山方舟）",
    keyEnv: "ARK_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: false,
      strictJson: false,
    },
    note: "模型名需填写方舟接入点 ID",
  },
  {
    id: "rustcode-minimax",
    shortName: "minimax",
    displayName: "MiniMax（编程套餐）",
    keyEnv: "MINIMAX_API_KEY",
    capabilities: {
      nativeTools: true,
      parallelTools: false,
      thinking: true,
      strictJson: true,
    },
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

const PROVIDER_STORAGE_KEY = "rustcode.provider";

export function loadLastProvider(fallback = ""): string {
  try {
    return localStorage.getItem(PROVIDER_STORAGE_KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveLastProvider(providerId: string): void {
  try {
    localStorage.setItem(PROVIDER_STORAGE_KEY, providerId);
  } catch {
    // Storage may be unavailable; the session still switches.
  }
}
