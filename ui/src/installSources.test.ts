import { beforeEach, describe, expect, it } from "vitest";
import {
  installSourceFor,
  INSTALL_SOURCES_KEY,
  recordInstallSource,
  removeInstallSource,
} from "./installSources";

describe("install sources", () => {
  beforeEach(() => {
    localStorage.clear();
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

  it("ignores malformed storage", () => {
    localStorage.setItem(INSTALL_SOURCES_KEY, "not json");
    expect(installSourceFor("extensions", "missing")).toBeUndefined();
  });
});
