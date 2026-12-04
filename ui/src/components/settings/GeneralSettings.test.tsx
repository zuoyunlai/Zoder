import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GeneralSettings } from "./GeneralSettings";
import { getLanguage, setLanguage } from "../../i18n";
import {
  getChatWidth,
  getFontSize,
  setChatWidth,
  setFontSize,
} from "../../preferences";

describe("GeneralSettings", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
    setChatWidth(960);
    setFontSize("default");
    window.localStorage.clear();
  });

  it("switches the interface language to English", () => {
    render(<GeneralSettings />);

    expect(screen.getByText("语言")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "English" }));

    expect(getLanguage()).toBe("en");
    expect(
      screen.getByRole("button", { name: "English" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Language")).toBeInTheDocument();
  });

  it("sets the chat width and font size", () => {
    render(<GeneralSettings />);

    fireEvent.change(screen.getByLabelText("聊天宽度"), {
      target: { value: "720" },
    });
    expect(getChatWidth()).toBe(720);

    fireEvent.click(screen.getByRole("button", { name: "大" }));
    expect(getFontSize()).toBe("large");
    expect(document.documentElement.style.fontSize).toBe("18px");
  });
});
