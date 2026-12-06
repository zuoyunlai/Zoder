import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { windowMock } = vi.hoisted(() => ({
  windowMock: {
    setSize: vi.fn().mockResolvedValue(undefined),
    center: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMock,
  LogicalSize: class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
  },
}));

import { GeneralSettings } from "./GeneralSettings";
import { getLanguage, setLanguage } from "../../i18n";
import {
  getChatWidth,
  getExportFormat,
  getFontSize,
  getShowThinking,
  setChatWidth,
  setExportFormat,
  setFontSize,
  setShowThinking,
} from "../../preferences";

describe("GeneralSettings", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
    setChatWidth(900);
    setFontSize("default");
    setShowThinking(false);
    setExportFormat("markdown");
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

  it("resets the window size and centers it", async () => {
    render(<GeneralSettings />);

    fireEvent.click(
      screen.getByRole("button", { name: "重置窗口大小与位置" }),
    );

    await waitFor(() => expect(windowMock.setSize).toHaveBeenCalled());
    expect(windowMock.setSize.mock.calls[0][0]).toMatchObject({
      width: 1000,
      height: 700,
    });
    expect(windowMock.center).toHaveBeenCalled();
  });

  it("resets appearance preferences after confirmation", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    setChatWidth(720);
    setFontSize("large");
    setShowThinking(true);
    setExportFormat("json");
    render(<GeneralSettings />);

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));

    expect(confirm).toHaveBeenCalled();
    expect(getChatWidth()).toBe(900);
    expect(getFontSize()).toBe("default");
    expect(getShowThinking()).toBe(false);
    expect(getExportFormat()).toBe("markdown");
    confirm.mockRestore();
  });
});
