import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hydrateInstallSources,
  installSourceFor,
  INSTALL_SOURCES_KEY,
  recordInstallSource,
  removeInstallSource,
  resetInstallSourcesCache,
} from "./installSources";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

describe("install sources", () => {
  beforeEach(() => {
    localStorage.clear();
    resetInstallSourcesCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation(() => Promise.resolve("null"));
  });

  it("records and removes extension and app sources", () => {
    recordInstallSource("extensions", "shell", { command: "npx" }, "custom");
    recordInstallSource("apps", "notes", { html: "<html />" }, "import");

    expect(installSourceFor("extensions", "shell")).toMatchObject({
      source: "custom",
    });
    expect(installSourceFor("apps", "notes")).toMatchObject({
      source: "import",
    });

    removeInstallSource("extensions", "shell");
    expect(installSourceFor("extensions", "shell")).toBeUndefined();
    expect(installSourceFor("apps", "notes")).toBeDefined();
  });

  it("hydrates from app data", async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({
        extensions: {
          shell: { hash: "abc", source: "custom", addedAt: "2026-12-09" },
        },
        apps: {},
      }),
    );

    await hydrateInstallSources();

    expect(installSourceFor("extensions", "shell")).toMatchObject({
      hash: "abc",
      source: "custom",
    });
  });

  it("ignores malformed storage", () => {
    localStorage.setItem(INSTALL_SOURCES_KEY, "not json");
    expect(installSourceFor("extensions", "missing")).toBeUndefined();
  });
});
