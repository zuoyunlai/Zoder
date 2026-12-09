import { createVersionedStorage } from "../settings/schema";

export type PaletteId = "ink" | "amber" | "forest" | "indigo";

export const PALETTE_STORAGE_KEY = "zoder.theme-palette";

export interface PaletteDefinition {
  id: PaletteId;
  label: string;
  light: [surface: string, accent: string];
  dark: [surface: string, accent: string];
}

/** The four built-in palettes, mirroring lunheng-cli's web theme. */
export const PALETTES: PaletteDefinition[] = [
  {
    id: "ink",
    label: "墨白",
    light: ["#fafafa", "#18181b"],
    dark: ["#0c0d10", "#f5f5f6"],
  },
  {
    id: "amber",
    label: "琥珀",
    light: ["#fdfbf7", "#a9683e"],
    dark: ["#1a1613", "#d8a77d"],
  },
  {
    id: "forest",
    label: "苔绿",
    light: ["#f9fbf7", "#4f7a42"],
    dark: ["#131b16", "#9ac4a3"],
  },
  {
    id: "indigo",
    label: "靛蓝",
    light: ["#f8fafc", "#3f66a3"],
    dark: ["#121924", "#8fb3e0"],
  },
];

const paletteStorage = createVersionedStorage({
  key: PALETTE_STORAGE_KEY,
  version: 1,
  empty: () => "ink" as PaletteId,
  parse: (value) =>
    value === "ink" || value === "amber" || value === "forest" || value === "indigo"
      ? value
      : undefined,
});

export function loadPalette(): PaletteId {
  return paletteStorage.load();
}

export function savePalette(palette: PaletteId): void {
  paletteStorage.save(palette);
}

export function applyPalette(palette: PaletteId): void {
  document.documentElement.dataset.palette = palette;
}
