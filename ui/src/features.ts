import { useSyncExternalStore } from "react";
import { createSettingsStore, type SettingDefinition } from "./settings/schema";

export type FeatureGroup = "recommended" | "advanced" | "experimental";

export const FEATURE_DEFINITIONS = [
  {
    id: "AttentionCenter",
    label: "注意力中心",
    description: "后台会话的审批、完成与错误提醒。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "ContextChips",
    label: "上下文 chips",
    description: "在输入框中以 chip 展示文件、目录与 Agent 引用。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "Elicitation",
    label: "结构化提问",
    description: "Agent 通过表单向用户补充信息。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "SymbolIndex",
    label: "符号索引",
    description: "工作区符号搜索、@ 菜单与文件大纲。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "LspDiagnostics",
    label: "LSP 诊断",
    description: "用本机语言服务器分析当前文件并在大纲中列出问题。",
    defaultValue: false,
    group: "advanced",
  },
  {
    id: "SubagentTasks",
    label: "子代理任务卡",
    description: "在工具卡中展示子代理任务进度与失败。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "Dictation",
    label: "语音听写",
    description: "用麦克风录音并由语音识别服务转写。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "Preview",
    label: "本地预览",
    description: "在右侧面板打开工具输出中的本地开发服务器。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "LocalControl",
    label: "本地控制 API",
    description: "允许本机脚本通过回环 JSON-RPC 驱动会话与审批。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "Terminal",
    label: "集成终端",
    description:
      "在右侧面板运行应用内 PowerShell；终端输出不会发送给模型。",
    defaultValue: false,
    group: "advanced",
  },
  {
    id: "ExternalBackend",
    label: "外部 ACP 后端",
    description:
      "在设置中添加第三方 ACP 智能体（本机进程或 WebSocket 服务），并切换 Zoder 使用的后端。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "RemoteWorkspace",
    label: "远程工作区",
    description: "通过 SSH 连接到远程后端。",
    defaultValue: false,
    group: "advanced",
  },
  {
    id: "MultiBackend",
    label: "多后端并发",
    description:
      "允许同时维持多个后端运行时、按线程绑定后端，并在首次启动时打开后端发现向导。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "SharedLibrary",
    label: "共享资产库",
    description:
      "集中管理 MCP 与技能，并按后端授权或投影；支持发现、计划式更新与 OAuth。",
    defaultValue: true,
    group: "recommended",
  },
  {
    id: "ZoderMcp",
    label: "Zoder MCP 协作",
    description:
      "向显式授权的后端提供 Zoder MCP 工具面（委派、线程与持久化任务）。",
    defaultValue: false,
    group: "advanced",
  },
  {
    id: "TerminalBackend",
    label: "终端托管后端",
    description:
      "允许没有 ACP 实现的 CLI 智能体以可见终端形态接入，并如实标注能力降级。",
    defaultValue: false,
    group: "experimental",
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  description: string;
  defaultValue: boolean;
  group: FeatureGroup;
}>;

export type FeatureId = (typeof FEATURE_DEFINITIONS)[number]["id"];

type FeatureSettings = Record<FeatureId, boolean>;

const definitions = Object.fromEntries(
  FEATURE_DEFINITIONS.map((feature) => [
    feature.id,
    {
      defaultValue: feature.defaultValue,
      parse: (value: unknown) =>
        typeof value === "boolean" ? value : undefined,
    },
  ]),
) as { [K in FeatureId]: SettingDefinition<boolean> };

const store = createSettingsStore<FeatureSettings>({
  key: "zoder.features",
  version: 2,
  definitions,
  migrate: (_values, fromVersion) => {
    if (fromVersion >= 2) return undefined;
    // Version 1 persisted every default value, so a stored `false` cannot be
    // told apart from "never changed". Upgrading adopts the recommended
    // defaults; any explicit off chosen afterwards is stored as version 2.
    return {
      ExternalBackend: true,
      MultiBackend: true,
      SharedLibrary: true,
    };
  },
});

export function isFeatureEnabled(id: FeatureId): boolean {
  return store.get()[id];
}

export function setFeatureEnabled(id: FeatureId, enabled: boolean): void {
  store.set({ [id]: enabled } as Partial<FeatureSettings>);
}

export function useFeature(id: FeatureId): boolean {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get()[id],
    () => store.get()[id],
  );
}

/** Effective feature map (for syncing to the Rust-side gate). */
export function allFeatureFlags(): FeatureSettings {
  return { ...store.get() };
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  return store.subscribe(listener);
}

/**
 * Mirrors the WebView switches into `features.json` so Rust commands enforce
 * the same kill switches. Outside Tauri this is a no-op.
 */
export async function syncFeatureFlagsToBackend(): Promise<void> {
  const core = await import("@tauri-apps/api/core");
  if (!core.isTauri()) return;
  await core.invoke("features_set", { flags: allFeatureFlags() });
}
