import { useSyncExternalStore } from "react";

export type FontSize = "small" | "default" | "large" | "xlarge";
export type ExportFormat = "markdown" | "json";

const WIDTH_KEY = "zoder.chatWidth";
const FONT_KEY = "zoder.fontSize";
const EXPORT_KEY = "zoder.exportFormat";
const THINKING_KEY = "zoder.showThinking";
const DEFAULT_WIDTH = 900;

const FONT_PX: Record<FontSize, string> = {
  small: "14px",
  default: "16px",
  large: "18px",
  xlarge: "20px",
};

const listeners = new Set<() => void>();

function loadWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(WIDTH_KEY));
    if (Number.isFinite(value) && value > 0) return value;
  } catch {
    // ignore
  }
  return DEFAULT_WIDTH;
}

function loadFontSize(): FontSize {
  try {
    const value = window.localStorage.getItem(FONT_KEY);
    if (value === "small" || value === "default" || value === "large" || value === "xlarge") {
      return value;
    }
  } catch {
    // ignore
  }
  return "default";
}

let chatWidth: number | null = loadWidth();
let fontSize: FontSize = loadFontSize();
let exportFormat: ExportFormat = loadExportFormat();
let showThinking = loadShowThinking();

function loadShowThinking(): boolean {
  try {
    return window.localStorage.getItem(THINKING_KEY) === "true";
  } catch {
    return false;
  }
}

export function getShowThinking(): boolean {
  return showThinking;
}

export function setShowThinking(value: boolean): void {
  showThinking = value;
  try {
    window.localStorage.setItem(THINKING_KEY, String(value));
  } catch {
    // ignore
  }
  emit();
}

export function useShowThinking(): boolean {
  return useSyncExternalStore(subscribe, getShowThinking, getShowThinking);
}

function loadExportFormat(): ExportFormat {
  try {
    const value = window.localStorage.getItem(EXPORT_KEY);
    if (value === "json") return "json";
  } catch {
    // ignore
  }
  return "markdown";
}

export function getExportFormat(): ExportFormat {
  return exportFormat;
}

export function setExportFormat(value: ExportFormat): void {
  exportFormat = value;
  try {
    window.localStorage.setItem(EXPORT_KEY, value);
  } catch {
    // ignore
  }
  emit();
}

export function useExportFormat(): ExportFormat {
  return useSyncExternalStore(subscribe, getExportFormat, getExportFormat);
}

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getChatWidth(): number | null {
  return chatWidth;
}

export function setChatWidth(value: number | null): void {
  chatWidth = value;
  try {
    if (value === null) {
      window.localStorage.removeItem(WIDTH_KEY);
    } else {
      window.localStorage.setItem(WIDTH_KEY, String(value));
    }
  } catch {
    // ignore
  }
  emit();
}

export function useChatWidth(): number | null {
  return useSyncExternalStore(subscribe, getChatWidth, getChatWidth);
}

export function getFontSize(): FontSize {
  return fontSize;
}

export function applyFontSize(value: FontSize): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.fontSize = FONT_PX[value];
}

export function setFontSize(value: FontSize): void {
  fontSize = value;
  try {
    window.localStorage.setItem(FONT_KEY, value);
  } catch {
    // ignore
  }
  applyFontSize(value);
  emit();
}

export function useFontSize(): FontSize {
  return useSyncExternalStore(subscribe, getFontSize, getFontSize);
}

export const FONT_SIZE_OPTIONS: Array<{ value: FontSize; label: string }> = [
  { value: "small", label: "小" },
  { value: "default", label: "默认" },
  { value: "large", label: "大" },
  { value: "xlarge", label: "特大" },
];

export const CHAT_WIDTH_OPTIONS: Array<{
  value: number | null;
  label: string;
}> = [
  { value: null, label: "自适应" },
  { value: 720, label: "窄" },
  { value: 900, label: "标准" },
  { value: 1080, label: "宽" },
  { value: 1280, label: "超宽" },
];
