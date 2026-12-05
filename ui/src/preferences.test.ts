import { afterEach, describe, expect, it } from "vitest";
import {
  getChatWidth,
  getExportFormat,
  getFontSize,
  setChatWidth,
  setExportFormat,
  setFontSize,
} from "./preferences";

describe("preferences", () => {
  afterEach(() => {
    setChatWidth(900);
    setFontSize("default");
    setExportFormat("markdown");
    window.localStorage.clear();
  });

  it("starts with a centered chat width and default font size", () => {
    expect(getChatWidth()).toBe(900);
    expect(getFontSize()).toBe("default");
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

  it("persists the export format", () => {
    expect(getExportFormat()).toBe("markdown");
    setExportFormat("json");
    expect(getExportFormat()).toBe("json");
    expect(window.localStorage.getItem("zoder.exportFormat")).toBe("json");
  });
});
