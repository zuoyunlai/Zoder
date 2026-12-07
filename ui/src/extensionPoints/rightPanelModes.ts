import type { FeatureId } from "../features";
import { extensionRegistry, type Extension } from "./registry";

export const RIGHT_PANEL_MODE_POINT = "rightPanel.mode";

export type RightPanelModeId = "files" | "content" | "symbols" | "preview";

export interface RightPanelMode {
  id: RightPanelModeId;
  label: string;
  feature?: FeatureId;
}

export function registerRightPanelMode(
  extension: Extension<RightPanelMode>,
): () => void {
  return extensionRegistry.register(extension);
}

export function resolveRightPanelModes(
  enabled: (feature: FeatureId) => boolean,
): RightPanelMode[] {
  return extensionRegistry
    .request<RightPanelMode>(RIGHT_PANEL_MODE_POINT)
    .map((extension) => extension.value)
    .filter((mode) => !mode.feature || enabled(mode.feature));
}

registerRightPanelMode({
  id: "core.files",
  point: RIGHT_PANEL_MODE_POINT,
  priority: 40,
  value: { id: "files", label: "文件" },
});

registerRightPanelMode({
  id: "core.content",
  point: RIGHT_PANEL_MODE_POINT,
  priority: 30,
  value: { id: "content", label: "内容" },
});

registerRightPanelMode({
  id: "core.symbols",
  point: RIGHT_PANEL_MODE_POINT,
  priority: 20,
  value: { id: "symbols", label: "符号", feature: "SymbolIndex" },
});

registerRightPanelMode({
  id: "core.preview",
  point: RIGHT_PANEL_MODE_POINT,
  priority: 10,
  value: { id: "preview", label: "预览", feature: "Preview" },
});
