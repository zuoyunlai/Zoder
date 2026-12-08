import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ThemeSettings } from "./settings/ThemeSettings";

describe("ThemeSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("style");
    document.documentElement.classList.remove("dark");
    document.body.removeAttribute("style");
  });

  afterEach(cleanup);

  it("rejects invalid themes and leaves the applied variables unchanged", () => {
    document.documentElement.style.setProperty("--primary", "original");
    render(<ThemeSettings />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: { value: JSON.stringify({ cssVars: {}, css: "body{}" }) },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("original");
    expect(screen.getByRole("alert")).toHaveTextContent("没有可用的主题变量");
  });

  it("applies a full Ztheme registry JSON with unprefixed keys", () => {
    render(<ThemeSettings />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: {
        value: JSON.stringify({
          name: "Registry",
          type: "registry:style",
          css: { "@layer base": { body: { "letter-spacing": "0em" } } },
          cssVars: {
            theme: { "font-sans": "Inter, system-ui, sans-serif" },
            light: {
              background: "oklch(1 0 0)",
              primary: "oklch(0.6 0.1 200)",
              "chart-1": "oklch(0.5 0.1 1)",
            },
          },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    expect(
      document.documentElement.style.getPropertyValue("--background"),
    ).toBe("oklch(1 0 0)");
    expect(
      document.documentElement.style.getPropertyValue("--font-sans"),
    ).toBe("Inter, system-ui, sans-serif");
    expect(screen.getByText("已应用：Registry")).toBeInTheDocument();
    expect(screen.getByText("已忽略 1 个不支持的变量")).toBeInTheDocument();
  });

  it("imports a theme from a Ztheme link", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          name: "Linked",
          cssVars: { light: { primary: "oklch(0.5 0.1 200)" } },
        }),
    });
    vi.stubGlobal("fetch", fetcher);
    render(<ThemeSettings />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: { value: "http://localhost:3001/editor/theme/ocean" },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    await waitFor(() =>
      expect(screen.getByText("已应用：Linked")).toBeInTheDocument(),
    );
    expect(fetcher).toHaveBeenCalledWith(
      "http://localhost:3001/r/themes/ocean",
      { headers: { Accept: "application/json" } },
    );
    vi.unstubAllGlobals();
  });

  it("applies a valid theme", () => {
    render(<ThemeSettings />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: {
        value: JSON.stringify({
          name: "Ocean",
          cssVars: { light: { "--primary": "oklch(0.62 0.19 260)" } },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.62 0.19 260)");
    expect(screen.getByText("已应用：Ocean")).toBeInTheDocument();
  });

  it("switches appearance mode", () => {
    render(<ThemeSettings />);

    fireEvent.click(screen.getByRole("button", { name: "深色" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "浅色" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("applies dark variables when dark mode is selected", () => {
    render(<ThemeSettings />);

    fireEvent.click(screen.getByRole("button", { name: "深色" }));
    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: {
        value: JSON.stringify({
          name: "Night",
          cssVars: { dark: { "--primary": "oklch(0.3 0.1 260)" } },
        }),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用主题" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.3 0.1 260)");
  });

  it("reports when there is no saved theme to copy", () => {
    window.localStorage.removeItem("zoder.ztheme");
    render(<ThemeSettings />);

    fireEvent.click(screen.getByRole("button", { name: "复制当前主题" }));
    expect(screen.getByText("还没有保存的主题")).toBeInTheDocument();
  });

  it("exports the saved theme as a file", () => {
    const createObjectURL = vi.fn(() => "blob:theme");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    window.localStorage.setItem(
      "zoder.ztheme",
      JSON.stringify({
        name: "Ocean",
        cssVars: { light: { "--primary": "oklch(0.62 0.19 260)" } },
      }),
    );

    render(<ThemeSettings />);
    fireEvent.click(screen.getByRole("button", { name: "导出主题文件" }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:theme");
    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.getByText("已导出主题文件")).toBeInTheDocument();
    click.mockRestore();
  });
});
