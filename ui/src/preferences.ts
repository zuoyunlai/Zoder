import { useSyncExternalStore } from "react";
import { createSettingsStore, type SettingDefinition } from "./settings/schema";
import type { PromptLanguage } from "./promptLanguage";

export type FontSize = "small" | "default" | "large" | "xlarge";
export type { PromptLanguage };
export type ExportFormat = "markdown" | "json";
export type DefaultMode = "auto" | "approve" | "smart_approve";
export type ReplyStyle = "detailed" | "compact";
export type UpdateChannel = "stable" | "preview";
export type DictationProviderChoice = "siliconflow" | "custom" | "model";

const WIDTH_KEY = "zoder.chatWidth";
const FONT_KEY = "zoder.fontSize";
const EXPORT_KEY = "zoder.exportFormat";
const THINKING_KEY = "zoder.showThinking";
const PROMPT_LANGUAGE_KEY = "zoder.promptLanguage";
const DEFAULT_MODE_KEY = "zoder.defaultMode";
const REPLY_STYLE_KEY = "zoder.replyStyle";
const SLASH_COMMANDS_KEY = "zoder.slashCommands";
const SPELL_CHECK_KEY = "zoder.spellCheck";
const LINE_NUMBERS_KEY = "zoder.lineNumbers";
const WRAP_LINES_KEY = "zoder.wrapLines";
const UPDATE_CHANNEL_KEY = "zoder.updateChannel";
const GUARDRAILS_KEY = "zoder.guardrailsEnabled";
const SESSION_BUDGET_KEY = "zoder.sessionBudgetUsd";
const TURN_BUDGET_KEY = "zoder.turnBudgetUsd";
const MODEL_STATUS_LINE_KEY = "zoder.modelStatusLine";
const TOOL_CALL_TITLES_KEY = "zoder.toolCallTitles";
const NEXT_QUESTION_KEY = "zoder.nextQuestion";
const DICTATION_PROVIDER_KEY = "zoder.dictationProvider";
const DEFAULT_WIDTH = 900;
export const DEFAULT_CHAT_WIDTH = DEFAULT_WIDTH;

const FONT_PX: Record<FontSize, string> = {
  small: "14px",
  default: "16px",
  large: "18px",
  xlarge: "20px",
};

interface AppSettings {
  chatWidth: number | null;
  fontSize: FontSize;
  exportFormat: ExportFormat;
  showThinking: boolean;
  promptLanguage: PromptLanguage;
  defaultMode: DefaultMode;
  replyStyle: ReplyStyle;
  slashCommands: boolean;
  spellCheck: boolean;
  lineNumbers: boolean;
  wrapLines: boolean;
  updateChannel: UpdateChannel;
  guardrailsEnabled: boolean;
  sessionBudgetUsd: number | null;
  turnBudgetUsd: number | null;
  modelStatusLine: boolean;
  toolCallTitles: boolean;
  nextQuestion: boolean;
  dictationProvider: DictationProviderChoice;
}

function stringValue(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function budgetValue(key: string): number | null {
  const value = Number(stringValue(key));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function flaggedOn(key: string, fallback: boolean): boolean {
  const value = stringValue(key);
  if (value === null) return fallback;
  return value !== "false";
}

function parseBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function parseWidth(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function parseBudget(value: unknown): number | null | undefined {
  if (value === null || value === 0) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

const definitions: {
  [K in keyof AppSettings]: SettingDefinition<AppSettings[K]>;
} = {
  chatWidth: { defaultValue: DEFAULT_WIDTH, parse: parseWidth },
  fontSize: {
    defaultValue: "default",
    parse: (value) =>
      value === "small" ||
      value === "default" ||
      value === "large" ||
      value === "xlarge"
        ? value
        : undefined,
  },
  exportFormat: {
    defaultValue: "markdown",
    parse: (value) =>
      value === "markdown" || value === "json" ? value : undefined,
  },
  showThinking: { defaultValue: false, parse: parseBoolean },
  promptLanguage: {
    defaultValue: "off",
    parse: (value) =>
      value === "off" || value === "ui" || value === "zh" || value === "en"
        ? value
        : undefined,
  },
  defaultMode: {
    defaultValue: "smart_approve",
    parse: (value) =>
      value === "auto" || value === "approve" || value === "smart_approve"
        ? value
        : undefined,
  },
  replyStyle: {
    defaultValue: "compact",
    parse: (value) =>
      value === "detailed" || value === "compact" ? value : undefined,
  },
  slashCommands: { defaultValue: true, parse: parseBoolean },
  spellCheck: { defaultValue: true, parse: parseBoolean },
  lineNumbers: { defaultValue: true, parse: parseBoolean },
  wrapLines: { defaultValue: true, parse: parseBoolean },
  updateChannel: {
    defaultValue: "stable",
    parse: (value) =>
      value === "stable" || value === "preview" ? value : undefined,
  },
  guardrailsEnabled: { defaultValue: true, parse: parseBoolean },
  sessionBudgetUsd: { defaultValue: null, parse: parseBudget },
  turnBudgetUsd: { defaultValue: null, parse: parseBudget },
  modelStatusLine: { defaultValue: false, parse: parseBoolean },
  toolCallTitles: { defaultValue: true, parse: parseBoolean },
  nextQuestion: { defaultValue: false, parse: parseBoolean },
  dictationProvider: {
    defaultValue: "siliconflow",
    parse: (value) =>
      value === "siliconflow" || value === "custom" || value === "model"
        ? value
        : undefined,
  },
};

function readLegacySettings(): Partial<AppSettings> {
  const width = Number(stringValue(WIDTH_KEY));
  const fontSize = stringValue(FONT_KEY);
  const exportFormat = stringValue(EXPORT_KEY);
  const defaultMode = stringValue(DEFAULT_MODE_KEY);
  const promptLanguage = stringValue(PROMPT_LANGUAGE_KEY);
  const updateChannel = stringValue(UPDATE_CHANNEL_KEY);
  const legacy: Partial<AppSettings> = {
    exportFormat: exportFormat === "json" ? "json" : "markdown",
    showThinking: stringValue(THINKING_KEY) === "true",
    promptLanguage:
      promptLanguage === "ui" ||
      promptLanguage === "zh" ||
      promptLanguage === "en"
        ? promptLanguage
        : "off",
    defaultMode:
      defaultMode === "auto" ||
      defaultMode === "approve" ||
      defaultMode === "smart_approve"
        ? defaultMode
        : "smart_approve",
    replyStyle:
      stringValue(REPLY_STYLE_KEY) === "detailed" ? "detailed" : "compact",
    slashCommands: flaggedOn(SLASH_COMMANDS_KEY, true),
    spellCheck: flaggedOn(SPELL_CHECK_KEY, true),
    lineNumbers: flaggedOn(LINE_NUMBERS_KEY, true),
    wrapLines: flaggedOn(WRAP_LINES_KEY, true),
    updateChannel: updateChannel === "preview" ? "preview" : "stable",
    guardrailsEnabled: flaggedOn(GUARDRAILS_KEY, true),
    sessionBudgetUsd: budgetValue(SESSION_BUDGET_KEY),
    turnBudgetUsd: budgetValue(TURN_BUDGET_KEY),
    modelStatusLine: flaggedOn(MODEL_STATUS_LINE_KEY, false),
    toolCallTitles: flaggedOn(TOOL_CALL_TITLES_KEY, true),
  };
  if (Number.isFinite(width) && width > 0) legacy.chatWidth = width;
  if (
    fontSize === "small" ||
    fontSize === "default" ||
    fontSize === "large" ||
    fontSize === "xlarge"
  ) {
    legacy.fontSize = fontSize;
  }
  return legacy;
}

const settings = createSettingsStore<AppSettings>({
  key: "zoder.settings",
  version: 1,
  definitions,
  legacy: readLegacySettings,
});

let current = settings.get();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update<K extends keyof AppSettings>(
  key: K,
  value: AppSettings[K],
  writeLegacy: () => void,
) {
  current = { ...current, [key]: value };
  settings.set({ [key]: value } as Partial<AppSettings>);
  try {
    writeLegacy();
  } catch {
    // Storage may be unavailable; the value still applies this session.
  }
  emit();
}

function writeFlag(key: string, value: boolean) {
  window.localStorage.setItem(key, String(value));
}

export function getLineNumbersEnabled(): boolean {
  return current.lineNumbers;
}

export function setLineNumbersEnabled(value: boolean): void {
  update("lineNumbers", value, () => writeFlag(LINE_NUMBERS_KEY, value));
}

export function useLineNumbersEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLineNumbersEnabled,
    getLineNumbersEnabled,
  );
}

export function getWrapLinesEnabled(): boolean {
  return current.wrapLines;
}

export function setWrapLinesEnabled(value: boolean): void {
  update("wrapLines", value, () => writeFlag(WRAP_LINES_KEY, value));
}

export function useWrapLinesEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getWrapLinesEnabled,
    getWrapLinesEnabled,
  );
}

export function getSpellCheckEnabled(): boolean {
  return current.spellCheck;
}

export function setSpellCheckEnabled(value: boolean): void {
  update("spellCheck", value, () => writeFlag(SPELL_CHECK_KEY, value));
}

export function useSpellCheckEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSpellCheckEnabled,
    getSpellCheckEnabled,
  );
}

export function getDefaultMode(): DefaultMode {
  return current.defaultMode;
}

export function setDefaultMode(value: DefaultMode): void {
  update("defaultMode", value, () =>
    window.localStorage.setItem(DEFAULT_MODE_KEY, value),
  );
}

export function useDefaultMode(): DefaultMode {
  return useSyncExternalStore(subscribe, getDefaultMode, getDefaultMode);
}

export function getReplyStyle(): ReplyStyle {
  return current.replyStyle;
}

export function setReplyStyle(value: ReplyStyle): void {
  update("replyStyle", value, () =>
    window.localStorage.setItem(REPLY_STYLE_KEY, value),
  );
}

export function useReplyStyle(): ReplyStyle {
  return useSyncExternalStore(subscribe, getReplyStyle, getReplyStyle);
}

export function getSlashCommandsEnabled(): boolean {
  return current.slashCommands;
}

export function setSlashCommandsEnabled(value: boolean): void {
  update("slashCommands", value, () => writeFlag(SLASH_COMMANDS_KEY, value));
}

export function useSlashCommandsEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSlashCommandsEnabled,
    getSlashCommandsEnabled,
  );
}

export function getShowThinking(): boolean {
  return current.showThinking;
}

export function setShowThinking(value: boolean): void {
  update("showThinking", value, () => writeFlag(THINKING_KEY, value));
}

export function useShowThinking(): boolean {
  return useSyncExternalStore(subscribe, getShowThinking, getShowThinking);
}

export function getPromptLanguage(): PromptLanguage {
  return current.promptLanguage;
}

export function setPromptLanguage(value: PromptLanguage): void {
  update("promptLanguage", value, () =>
    window.localStorage.setItem(PROMPT_LANGUAGE_KEY, value),
  );
}

export function usePromptLanguage(): PromptLanguage {
  return useSyncExternalStore(
    subscribe,
    getPromptLanguage,
    getPromptLanguage,
  );
}

export function getExportFormat(): ExportFormat {
  return current.exportFormat;
}

export function setExportFormat(value: ExportFormat): void {
  update("exportFormat", value, () =>
    window.localStorage.setItem(EXPORT_KEY, value),
  );
}

export function useExportFormat(): ExportFormat {
  return useSyncExternalStore(subscribe, getExportFormat, getExportFormat);
}

export function getUpdateChannel(): UpdateChannel {
  return current.updateChannel;
}

export function setUpdateChannel(value: UpdateChannel): void {
  update("updateChannel", value, () =>
    window.localStorage.setItem(UPDATE_CHANNEL_KEY, value),
  );
}

export function getChatWidth(): number | null {
  return current.chatWidth;
}

export function setChatWidth(value: number | null): void {
  update("chatWidth", value, () => {
    if (value === null) {
      window.localStorage.removeItem(WIDTH_KEY);
    } else {
      window.localStorage.setItem(WIDTH_KEY, String(value));
    }
  });
}

export function useChatWidth(): number | null {
  return useSyncExternalStore(subscribe, getChatWidth, getChatWidth);
}

export function getFontSize(): FontSize {
  return current.fontSize;
}

export function applyFontSize(value: FontSize): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.fontSize = FONT_PX[value];
}

export function setFontSize(value: FontSize): void {
  update("fontSize", value, () =>
    window.localStorage.setItem(FONT_KEY, value),
  );
  applyFontSize(value);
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

export function getGuardrailsEnabled(): boolean {
  return current.guardrailsEnabled;
}

export function setGuardrailsEnabled(value: boolean): void {
  update("guardrailsEnabled", value, () => writeFlag(GUARDRAILS_KEY, value));
}

export function useGuardrailsEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getGuardrailsEnabled,
    getGuardrailsEnabled,
  );
}

export function getSessionBudgetUsd(): number | null {
  return current.sessionBudgetUsd;
}

export function setSessionBudgetUsd(value: number | null): void {
  update("sessionBudgetUsd", value, () => {
    if (value === null) {
      window.localStorage.removeItem(SESSION_BUDGET_KEY);
    } else {
      window.localStorage.setItem(SESSION_BUDGET_KEY, String(value));
    }
  });
}

export function useSessionBudgetUsd(): number | null {
  return useSyncExternalStore(
    subscribe,
    getSessionBudgetUsd,
    getSessionBudgetUsd,
  );
}

export function getTurnBudgetUsd(): number | null {
  return current.turnBudgetUsd;
}

export function setTurnBudgetUsd(value: number | null): void {
  update("turnBudgetUsd", value, () => {
    if (value === null) {
      window.localStorage.removeItem(TURN_BUDGET_KEY);
    } else {
      window.localStorage.setItem(TURN_BUDGET_KEY, String(value));
    }
  });
}

export function useTurnBudgetUsd(): number | null {
  return useSyncExternalStore(
    subscribe,
    getTurnBudgetUsd,
    getTurnBudgetUsd,
  );
}

export function getModelStatusLineEnabled(): boolean {
  return current.modelStatusLine;
}

export function setModelStatusLineEnabled(value: boolean): void {
  update("modelStatusLine", value, () =>
    writeFlag(MODEL_STATUS_LINE_KEY, value),
  );
}

export function getToolCallTitlesEnabled(): boolean {
  return current.toolCallTitles;
}

export function setToolCallTitlesEnabled(value: boolean): void {
  update("toolCallTitles", value, () =>
    writeFlag(TOOL_CALL_TITLES_KEY, value),
  );
}

export function useToolCallTitlesEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getToolCallTitlesEnabled,
    getToolCallTitlesEnabled,
  );
}

export function getNextQuestionEnabled(): boolean {
  return current.nextQuestion;
}

export function setNextQuestionEnabled(value: boolean): void {
  update("nextQuestion", value, () => writeFlag(NEXT_QUESTION_KEY, value));
}

export function useNextQuestionEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getNextQuestionEnabled,
    getNextQuestionEnabled,
  );
}

export function getDictationProvider(): DictationProviderChoice {
  return current.dictationProvider;
}

export function setDictationProvider(value: DictationProviderChoice): void {
  update("dictationProvider", value, () =>
    window.localStorage.setItem(DICTATION_PROVIDER_KEY, value),
  );
}

export function useDictationProvider(): DictationProviderChoice {
  return useSyncExternalStore(
    subscribe,
    getDictationProvider,
    getDictationProvider,
  );
}

export function useModelStatusLineEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getModelStatusLineEnabled,
    getModelStatusLineEnabled,
  );
}
