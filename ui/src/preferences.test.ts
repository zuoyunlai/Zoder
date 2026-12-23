import { afterEach, describe, expect, it } from "vitest";
import {
  getChatWidth,
  getDictationProvider,
  getExportFormat,
  getFontSize,
  getGuardrailsEnabled,
  getModelStatusLineEnabled,
  getPromptLanguage,
  getSessionBudgetUsd,
  getShowThinking,
  getToolCallTitlesEnabled,
  getTurnBudgetUsd,
  getUpdateChannel,
  setChatWidth,
  setDictationProvider,
  setExportFormat,
  setFontSize,
  setGuardrailsEnabled,
  setModelStatusLineEnabled,
  setPromptLanguage,
  setSessionBudgetUsd,
  setShowThinking,
  setToolCallTitlesEnabled,
  setTurnBudgetUsd,
  setUpdateChannel,
} from "./preferences";

describe("preferences", () => {
  afterEach(() => {
    setChatWidth(900);
    setFontSize("default");
    setExportFormat("markdown");
    setShowThinking(false);
    setPromptLanguage("off");
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setModelStatusLineEnabled(false);
    setToolCallTitlesEnabled(true);
    setDictationProvider("siliconflow");
    window.localStorage.clear();
  });

  it("starts with a centered chat width and default font size", () => {
    expect(getChatWidth()).toBe(900);
    expect(getFontSize()).toBe("default");
  });

  it("defaults to the stable update channel and persists preview", () => {
    expect(getUpdateChannel()).toBe("stable");

    setUpdateChannel("preview");

    expect(getUpdateChannel()).toBe("preview");
    expect(window.localStorage.getItem("zoder.updateChannel")).toBe("preview");
  });

  it("defaults the model status line off and persists it", () => {
    expect(getModelStatusLineEnabled()).toBe(false);

    setModelStatusLineEnabled(true);

    expect(getModelStatusLineEnabled()).toBe(true);
    expect(window.localStorage.getItem("zoder.modelStatusLine")).toBe("true");
    const stored = JSON.parse(
      window.localStorage.getItem("zoder.settings") ?? "{}",
    );
    expect(stored.values.modelStatusLine).toBe(true);
  });

  it("defaults tool call titles on and persists disabling them", () => {
    expect(getToolCallTitlesEnabled()).toBe(true);

    setToolCallTitlesEnabled(false);

    expect(getToolCallTitlesEnabled()).toBe(false);
    expect(window.localStorage.getItem("zoder.toolCallTitles")).toBe("false");
    const stored = JSON.parse(
      window.localStorage.getItem("zoder.settings") ?? "{}",
    );
    expect(stored.values.toolCallTitles).toBe(false);
  });

  it("defaults voice input to SiliconFlow and persists the choice", () => {
    expect(getDictationProvider()).toBe("siliconflow");

    setDictationProvider("custom");

    expect(getDictationProvider()).toBe("custom");
    expect(window.localStorage.getItem("zoder.dictationProvider")).toBe(
      "custom",
    );
  });

  it("mirrors preferences into the versioned settings schema", () => {    setChatWidth(720);

    const stored = JSON.parse(
      window.localStorage.getItem("zoder.settings") ?? "{}",
    );
    expect(stored.version).toBe(1);
    expect(stored.values.chatWidth).toBe(720);
  });

  it("persists chat width and font size", () => {
    setChatWidth(720);
    expect(getChatWidth()).toBe(720);
    expect(window.localStorage.getItem("zoder.chatWidth")).toBe("720");

    setFontSize("large");
    expect(getFontSize()).toBe("large");
    expect(window.localStorage.getItem("zoder.fontSize")).toBe("large");
    expect(document.documentElement.style.fontSize).toBe("18px");
  });

  it("supports full-width chat", () => {
    setChatWidth(null);
    expect(getChatWidth()).toBeNull();
  });

  it("persists the thinking preference", () => {
    expect(getShowThinking()).toBe(false);
    setShowThinking(true);
    expect(getShowThinking()).toBe(true);
    expect(window.localStorage.getItem("zoder.showThinking")).toBe("true");
  });

  it("defaults the prompt language off and persists the choice", () => {
    expect(getPromptLanguage()).toBe("off");
    setPromptLanguage("zh");
    expect(getPromptLanguage()).toBe("zh");
    expect(window.localStorage.getItem("zoder.promptLanguage")).toBe("zh");
    const stored = JSON.parse(
      window.localStorage.getItem("zoder.settings") ?? "{}",
    );
    expect(stored.values.promptLanguage).toBe("zh");
  });

  it("persists the export format", () => {
    expect(getExportFormat()).toBe("markdown");
    setExportFormat("json");
    expect(getExportFormat()).toBe("json");
    expect(window.localStorage.getItem("zoder.exportFormat")).toBe("json");
  });

  it("persists guardrail settings and clearing a budget", () => {
    expect(getGuardrailsEnabled()).toBe(true);
    expect(getSessionBudgetUsd()).toBeNull();

    setGuardrailsEnabled(false);
    setSessionBudgetUsd(5);
    setTurnBudgetUsd(0.5);

    expect(getGuardrailsEnabled()).toBe(false);
    expect(getSessionBudgetUsd()).toBe(5);
    expect(getTurnBudgetUsd()).toBe(0.5);
    expect(window.localStorage.getItem("zoder.sessionBudgetUsd")).toBe("5");

    setSessionBudgetUsd(null);
    expect(getSessionBudgetUsd()).toBeNull();
    expect(window.localStorage.getItem("zoder.sessionBudgetUsd")).toBeNull();
  });
});
