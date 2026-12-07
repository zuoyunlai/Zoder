import { useSyncExternalStore } from "react";

export type FontSize = "small" | "default" | "large" | "xlarge";
export type ExportFormat = "markdown" | "json";
export type DefaultMode = "auto" | "approve" | "smart_approve";
export type ReplyStyle = "detailed" | "compact";
export type UpdateChannel = "stable" | "preview";

const WIDTH_KEY = "zoder.chatWidth";
const FONT_KEY = "zoder.fontSize";
const EXPORT_KEY = "zoder.exportFormat";
const THINKING_KEY = "zoder.showThinking";
const DEFAULT_MODE_KEY = "zoder.defaultMode";
const REPLY_STYLE_KEY = "zoder.replyStyle";
const SLASH_COMMANDS_KEY = "zoder.slashCommands";
const SPELL_CHECK_KEY = "zoder.spellCheck";
const LINE_NUMBERS_KEY = "zoder.lineNumbers";
const WRAP_LINES_KEY = "zoder.wrapLines";
const DEFAULT_WIDTH = 900;
export const DEFAULT_CHAT_WIDTH = DEFAULT_WIDTH;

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
let defaultMode = loadDefaultMode();
let replyStyle = loadReplyStyle();
let slashCommandsEnabled = loadSlashCommandsEnabled();
let spellCheckEnabled = loadSpellCheckEnabled();
let lineNumbersEnabled = loadLineNumbersEnabled();
let wrapLinesEnabled = loadWrapLinesEnabled();

function loadDefaultMode(): DefaultMode {
  try {
    const value = window.localStorage.getItem(DEFAULT_MODE_KEY);
    if (value === "auto" || value === "approve" || value === "smart_approve") {
      return value;
    }
  } catch {
    // ignore
  }
  return "smart_approve";
}

function loadReplyStyle(): ReplyStyle {
  try {
    return window.localStorage.getItem(REPLY_STYLE_KEY) === "detailed"
      ? "detailed"
      : "compact";
  } catch {
    return "compact";
  }
}

function loadLineNumbersEnabled(): boolean {
  try {
    return window.localStorage.getItem(LINE_NUMBERS_KEY) !== "false";
  } catch {
    return true;
  }
}

export function getLineNumbersEnabled(): boolean {
  return lineNumbersEnabled;
}

export function setLineNumbersEnabled(value: boolean): void {
  lineNumbersEnabled = value;
  try {
    window.localStorage.setItem(LINE_NUMBERS_KEY, String(value));
  } catch {
    // ignore
  }
  emit();
}

export function useLineNumbersEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLineNumbersEnabled,
    getLineNumbersEnabled,
  );
}

function loadWrapLinesEnabled(): boolean {
  try {
    return window.localStorage.getItem(WRAP_LINES_KEY) !== "false";
  } catch {
    return true;
  }
}

export function getWrapLinesEnabled(): boolean {
  return wrapLinesEnabled;
}

export function setWrapLinesEnabled(value: boolean): void {
  wrapLinesEnabled = value;
  try {
    window.localStorage.setItem(WRAP_LINES_KEY, String(value));
  } catch {
    // ignore
  }
  emit();
}

export function useWrapLinesEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getWrapLinesEnabled,
    getWrapLinesEnabled,
  );
}

function loadSpellCheckEnabled(): boolean {
  try {
    return window.localStorage.getItem(SPELL_CHECK_KEY) !== "false";
  } catch {
    return true;
  }
}

export function getSpellCheckEnabled(): boolean {
  return spellCheckEnabled;
}

export function setSpellCheckEnabled(value: boolean): void {
  spellCheckEnabled = value;
  try {
    window.localStorage.setItem(SPELL_CHECK_KEY, String(value));
  } catch {
    // ignore
  }
  emit();
}

export function useSpellCheckEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSpellCheckEnabled,
    getSpellCheckEnabled,
  );
}

function loadSlashCommandsEnabled(): boolean {
  try {
    return window.localStorage.getItem(SLASH_COMMANDS_KEY) !== "false";
  } catch {
    return true;
  }
}

export function getDefaultMode(): DefaultMode {
  return defaultMode;
}

export function setDefaultMode(value: DefaultMode): void {
  defaultMode = value;
  try {
    window.localStorage.setItem(DEFAULT_MODE_KEY, value);
  } catch {
    // ignore
  }
  emit();
}

export function useDefaultMode(): DefaultMode {
  return useSyncExternalStore(subscribe, getDefaultMode, getDefaultMode);
}

export function getReplyStyle(): ReplyStyle {
  return replyStyle;
}

export function setReplyStyle(value: ReplyStyle): void {
  replyStyle = value;
  try {
    window.localStorage.setItem(REPLY_STYLE_KEY, value);
  } catch {
    // ignore
  }
  emit();
}

export function useReplyStyle(): ReplyStyle {
  return useSyncExternalStore(subscribe, getReplyStyle, getReplyStyle);
}

export function getSlashCommandsEnabled(): boolean {
  return slashCommandsEnabled;
}

export function setSlashCommandsEnabled(value: boolean): void {
  slashCommandsEnabled = value;
  try {
    window.localStorage.setItem(SLASH_COMMANDS_KEY, String(value));
  } catch {
    // ignore
  }
  emit();
}

export function useSlashCommandsEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSlashCommandsEnabled,
    getSlashCommandsEnabled,
  );
}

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

const UPDATE_CHANNEL_KEY = "zoder.updateChannel";

function loadUpdateChannel(): UpdateChannel {
  try {
    if (window.localStorage.getItem(UPDATE_CHANNEL_KEY) === "preview") {
      return "preview";
    }
  } catch {
    // ignore
  }
  return "stable";
}

let updateChannel = loadUpdateChannel();

export function getUpdateChannel(): UpdateChannel {
  return updateChannel;
}

export function setUpdateChannel(value: UpdateChannel): void {
  updateChannel = value;
  try {
    window.localStorage.setItem(UPDATE_CHANNEL_KEY, value);
  } catch {
    // ignore
  }
  emit();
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
