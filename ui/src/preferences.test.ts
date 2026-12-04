import { afterEach, describe, expect, it } from "vitest";
import {
  getChatWidth,
  getFontSize,
  setChatWidth,
  setFontSize,
} from "./preferences";

describe("preferences", () => {
  afterEach(() => {
    setChatWidth(960);
    setFontSize("default");
    window.localStorage.clear();
  });

  it("starts with a centered chat width and default font size", () => {
    expect(getChatWidth()).toBe(960);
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
});
