import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GeneralSettings } from "./GeneralSettings";
import { getLanguage, setLanguage } from "../../i18n";

describe("GeneralSettings", () => {
  afterEach(() => {
    cleanup();
    setLanguage("zh");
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
});
