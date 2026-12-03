import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeImportDialog } from "./ThemeImportDialog";

describe("ThemeImportDialog", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style");
    document.documentElement.classList.remove("dark");
    document.body.removeAttribute("style");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("rejects invalid themes and leaves the applied variables unchanged", () => {
    document.documentElement.style.setProperty("--primary", "original");
    render(<ThemeImportDialog open onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText("主题 JSON"), {
      target: { value: JSON.stringify({ cssVars: {}, css: "body{}" }) },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));

    expect(
      document.documentElement.style.getPropertyValue("--primary"),
    ).toBe("original");
    expect(screen.getByRole("alert")).toHaveTextContent("css");
  });

  it("applies a valid theme and reports its name", () => {
    const onApplied = vi.fn();
    render(
      <ThemeImportDialog open onClose={() => {}} onApplied={onApplied} />,
    );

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
    expect(onApplied).toHaveBeenCalledWith("Ocean");
  });
});
