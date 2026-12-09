import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { THEME_STORAGE_KEY } from "../../theme/storage";
import { ThemeSettings } from "./ThemeSettings";

const theme = {
  name: "Ocean",
  cssVars: { light: { "--primary": "oklch(0.6 0.1 200)" } },
};

describe("ThemeSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.palette;
  });

  afterEach(cleanup);

  it("switches between the four built-in palettes", () => {
    render(<ThemeSettings />);

    expect(screen.getByRole("button", { name: /墨白/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: /苔绿/ }));

    expect(screen.getByRole("button", { name: /苔绿/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(document.documentElement.dataset.palette).toBe("forest");
    expect(localStorage.getItem("zoder.theme-palette")).toContain("forest");
    expect(screen.getByText("已切换配色：苔绿")).toBeInTheDocument();
  });

  it("applies pasted theme JSON and saves it", () => {
    render(<ThemeSettings />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: { value: JSON.stringify(theme) },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    expect(screen.getByText("已应用：Ocean")).toBeInTheDocument();
    expect(screen.getByText("当前使用自定义主题")).toBeInTheDocument();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toContain("Ocean");
  });

  it("pastes a theme from the clipboard", async () => {
    const readText = vi
      .fn()
      .mockResolvedValue(JSON.stringify(theme));
    Object.defineProperty(navigator, "clipboard", {
      value: { readText, writeText: vi.fn() },
      configurable: true,
    });
    render(<ThemeSettings />);

    fireEvent.click(screen.getByRole("button", { name: "从剪贴板粘贴" }));

    await waitFor(() =>
      expect(screen.getByLabelText("主题 JSON")).toHaveValue(
        JSON.stringify(theme),
      ),
    );
  });

  it("loads the saved theme into the editor", () => {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
    render(<ThemeSettings />);

    expect(screen.getByText("当前使用自定义主题")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "载入当前主题" }));

    const editor = screen.getByLabelText("主题 JSON") as HTMLTextAreaElement;
    expect(JSON.parse(editor.value)).toEqual(theme);
    expect(screen.getByText("保存的主题已载入编辑器")).toBeInTheDocument();
  });

  it("clears a saved theme after confirmation", () => {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ThemeSettings />);

    fireEvent.click(screen.getByRole("button", { name: "清除自定义主题" }));

    expect(confirm).toHaveBeenCalled();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(screen.getByText("已清除自定义主题")).toBeInTheDocument();
    expect(screen.getByText("当前使用内置主题")).toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue("--primary")).toBe(
      "",
    );

    confirm.mockRestore();
  });
});
