import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ThemeImportResult } from "./import";
import { normalizeTheme } from "./import";
import { ThemeValidationError } from "./validate";

const MAX_THEME_BYTES = 1024 * 1024;

const REGISTRY_PATH = /^\/r\/themes\/([^/]+?)(?:\.json)?\/?$/;
const EDITOR_PATH = /^\/editor\/theme(?:\/([^/]+))?\/?$/;
const THEME_PATH = /^\/themes\/([^/]+)\/?$/;

function linkError(): ThemeValidationError {
  return new ThemeValidationError([
    "the link does not point to a Ztheme theme",
  ]);
}

export function isThemeUrl(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

export function resolveThemeJsonUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw linkError();
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw linkError();
  }
  if (url.pathname === "/r/themes/index.json") {
    throw linkError();
  }
  if (REGISTRY_PATH.test(url.pathname)) {
    return url.toString();
  }

  let slug = url.searchParams.get("preset");
  if (!slug) {
    const editor = EDITOR_PATH.exec(url.pathname);
    slug = editor?.[1] ? decodeURIComponent(editor[1]) : null;
  }
  if (!slug) {
    const themePage = THEME_PATH.exec(url.pathname);
    slug = themePage?.[1] ? decodeURIComponent(themePage[1]) : null;
  }
  if (!slug) {
    throw linkError();
  }

  return new URL(`/r/themes/${encodeURIComponent(slug)}`, url.origin).toString();
}

/**
 * Audit C16: the release CSP blocks page-side `fetch` to theme hosts
 * (`connect-src` only allows self and api.github.com), so "import from link"
 * silently failed in every packaged build. The desktop runs the download in
 * Rust (`fetch_theme_url`, HTTPS + size cap + timeout); the browser pairing
 * page keeps the plain fetch and reports the CSP failure honestly.
 */
async function tauriThemeFetcher(input: RequestInfo | URL): Promise<Response> {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const text = await invoke<string>("fetch_theme_url", { url });
  return new Response(text, { status: 200 });
}

export function themeFetcher(): typeof fetch {
  return isTauri() ? tauriThemeFetcher : fetch;
}

export async function fetchThemeFromUrl(
  input: string,
  fetcher: typeof fetch = themeFetcher(),
): Promise<ThemeImportResult> {
  const url = resolveThemeJsonUrl(input);

  let text: string;
  try {
    const response = await fetcher(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new ThemeValidationError([
        "could not read the theme from the link",
      ]);
    }
    text = await response.text();
  } catch (error) {
    if (error instanceof ThemeValidationError) throw error;
    throw new ThemeValidationError(["could not read the theme from the link"]);
  }

  if (text.length > MAX_THEME_BYTES) {
    throw new ThemeValidationError(["the theme is too large"]);
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ThemeValidationError(["the theme link did not return JSON"]);
  }

  return normalizeTheme(data);
}
