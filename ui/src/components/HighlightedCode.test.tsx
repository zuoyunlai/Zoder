import { describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HighlightedCode } from "./HighlightedCode";
import { highlightTokens, languageFromPath, languageFromToolTitle, normalizeLanguage } from "../highlight";

describe("syntax highlighting", () => {
  it("maps file extensions to languages", () => {
    expect(languageFromPath("src/main.rs")).toBe("rust");
    expect(languageFromPath("App.tsx")).toBe("tsx");
    expect(languageFromPath("README.md")).toBe("markdown");
    expect(languageFromPath("Dockerfile")).toBe("dockerfile");
    expect(normalizeLanguage("js")).toBe("javascript");
    expect(normalizeLanguage("unknown")).toBeNull();
    expect(
      languageFromToolTitle(
        "shell · Get-Content docs/superpowers/plans/*.md -TotalCount 20",
      ),
    ).toBe("markdown");
    expect(languageFromToolTitle("shell · cat src/main.rs")).toBe("rust");
  });

  it("highlights directly", async () => {
    const tokens = await highlightTokens("const answer = 42;", "typescript");
    expect(tokens[0].length).toBeGreaterThan(0);
  }, 30_000);

  it("renders shiki tokens with light and dark colors", async () => {
    const view = render(
      <HighlightedCode code={"const answer = 42;"} language="ts" />,
    );
    await waitFor(
      () => {
        const token = view.container.querySelector<HTMLElement>(".shiki-token");
        expect(token).toBeTruthy();
        expect(token?.getAttribute("style")).toContain("--shiki-light");
        expect(token?.getAttribute("style")).toContain("--shiki-dark");
      },
      { timeout: 15_000 },
    );
    cleanup();
  }, 20_000);
});
