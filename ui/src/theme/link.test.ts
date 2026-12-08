import { describe, expect, it, vi } from "vitest";
import { fetchThemeFromUrl, isThemeUrl, resolveThemeJsonUrl } from "./link";
import { ThemeValidationError } from "./validate";

const registryItem = {
  name: "Ocean",
  cssVars: {
    light: { background: "oklch(1 0 0)" },
    dark: { background: "oklch(0.145 0 0)" },
  },
};

describe("isThemeUrl", () => {
  it("recognises http and https links", () => {
    expect(isThemeUrl(" http://localhost:3001/editor/theme/ocean ")).toBe(true);
    expect(isThemeUrl("https://ztheme.example/r/themes/ocean")).toBe(true);
  });

  it("leaves JSON text alone", () => {
    expect(isThemeUrl('{"cssVars":{}}')).toBe(false);
  });
});

describe("resolveThemeJsonUrl", () => {
  it("maps an editor link to the registry endpoint", () => {
    expect(
      resolveThemeJsonUrl("http://localhost:3001/editor/theme/modern-minimal"),
    ).toBe("http://localhost:3001/r/themes/modern-minimal");
  });

  it("maps an editor preset link to the registry endpoint", () => {
    expect(
      resolveThemeJsonUrl(
        "http://localhost:3001/editor/theme?preset=modern-minimal",
      ),
    ).toBe("http://localhost:3001/r/themes/modern-minimal");
  });

  it("maps a public theme page to the registry endpoint", () => {
    expect(resolveThemeJsonUrl("http://localhost:3001/themes/ocean")).toBe(
      "http://localhost:3001/r/themes/ocean",
    );
  });

  it("keeps a direct registry link", () => {
    expect(
      resolveThemeJsonUrl("http://localhost:3001/r/themes/ocean"),
    ).toBe("http://localhost:3001/r/themes/ocean");
  });

  it("rejects links that do not identify a theme", () => {
    expect(() =>
      resolveThemeJsonUrl("http://localhost:3001/editor/theme"),
    ).toThrow(ThemeValidationError);
    expect(() =>
      resolveThemeJsonUrl("http://localhost:3001/r/themes/index.json"),
    ).toThrow(ThemeValidationError);
  });
});

describe("fetchThemeFromUrl", () => {
  it("fetches and normalizes a theme", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(registryItem),
    });

    const result = await fetchThemeFromUrl(
      "http://localhost:3001/editor/theme/ocean",
      fetcher as unknown as typeof fetch,
    );

    expect(fetcher).toHaveBeenCalledWith(
      "http://localhost:3001/r/themes/ocean",
      { headers: { Accept: "application/json" } },
    );
    expect(result.theme.cssVars.light?.["--background"]).toBe("oklch(1 0 0)");
  });

  it("reports a failed request", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: false,
      text: async () => "not found",
    });

    await expect(
      fetchThemeFromUrl(
        "http://localhost:3001/r/themes/missing",
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toThrow(ThemeValidationError);
  });

  it("reports a response that is not JSON", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "<html>not json</html>",
    });

    await expect(
      fetchThemeFromUrl(
        "http://localhost:3001/r/themes/ocean",
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toThrow(ThemeValidationError);
  });
});
