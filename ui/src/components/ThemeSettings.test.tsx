import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeSettings } from "./settings/ThemeSettings";

describe("ThemeSettings", () => {
  beforeEach(() => {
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
    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("original");
    expect(screen.getByRole("alert")).toHaveTextContent("css");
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
    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("oklch(0.62 0.19 260)");
    expect(screen.getByText("已应用：Ocean")).toBeInTheDocument();
  });
});
