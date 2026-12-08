import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadDisabledExtensions,
  setExtensionDisabled,
} from "./disabled";
import { extensionRegistry } from "./registry";

describe("disabled extension persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    extensionRegistry.setDisabled([]);
  });

  afterEach(() => {
    extensionRegistry.setDisabled([]);
    localStorage.clear();
  });

  it("persists disabled ids and reloads them", () => {
    expect(setExtensionDisabled("core.diff", true)).toEqual(["core.diff"]);
    expect(extensionRegistry.disabled()).toEqual(["core.diff"]);

    extensionRegistry.setDisabled([]);
    expect(loadDisabledExtensions()).toEqual(["core.diff"]);
    expect(extensionRegistry.disabled()).toEqual(["core.diff"]);
  });

  it("re-enables an extension and rewrites the stored list", () => {
    setExtensionDisabled("core.diff", true);
    setExtensionDisabled("core.subagent-tasks", true);
    expect(setExtensionDisabled("core.diff", false)).toEqual([
      "core.subagent-tasks",
    ]);

    const stored = JSON.parse(
      localStorage.getItem("zoder.extensionPoints.disabled") ?? "{}",
    );
    expect(stored.value).toEqual(["core.subagent-tasks"]);
  });
});
