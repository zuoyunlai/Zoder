import { describe, expect, it } from "vitest";
import { createExtensionRegistry } from "./registry";

describe("extension registry", () => {
  it("returns the extensions registered for a point, highest priority first", () => {
    const registry = createExtensionRegistry();
    registry.register({ id: "low", point: "tool.result", priority: 1, value: "low" });
    registry.register({ id: "high", point: "tool.result", priority: 10, value: "high" });
    registry.register({ id: "other", point: "right-panel", value: "other" });

    expect(registry.request<string>("tool.result").map((item) => item.value)).toEqual([
      "high",
      "low",
    ]);
    expect(registry.request<string>("unknown")).toEqual([]);
  });

  it("lists registered extensions sorted by point and id", () => {
    const registry = createExtensionRegistry();
    registry.register({ id: "tool", point: "tool.result", value: true });
    registry.register({ id: "panel", point: "right-panel", value: true });

    expect(registry.list().map((item) => item.id)).toEqual(["panel", "tool"]);
  });

  it("unregisters by id and through the returned disposer", () => {
    const registry = createExtensionRegistry();
    const dispose = registry.register({
      id: "temporary",
      point: "tool.result",
      value: true,
    });
    registry.register({ id: "kept", point: "tool.result", value: true });

    dispose();

    expect(registry.request("tool.result").map((item) => item.id)).toEqual(["kept"]);
    registry.unregister("kept");
    expect(registry.request("tool.result")).toEqual([]);
  });

  it("replaces an existing extension with the same id instead of duplicating it", () => {
    const registry = createExtensionRegistry();
    registry.register({ id: "diff", point: "tool.result", value: "first" });
    registry.register({ id: "diff", point: "tool.result", priority: 5, value: "second" });

    const found = registry.request<string>("tool.result");
    expect(found).toHaveLength(1);
    expect(found[0].value).toBe("second");
  });

  it("filters disabled extension ids until the disabled list is replaced", () => {
    const registry = createExtensionRegistry();
    registry.register({ id: "diff", point: "tool.result", value: true });
    registry.register({ id: "subagent", point: "tool.result", value: true });

    registry.setDisabled(["diff"]);
    expect(registry.request("tool.result").map((item) => item.id)).toEqual([
      "subagent",
    ]);
    expect(registry.disabled()).toEqual(["diff"]);

    registry.setDisabled([]);
    expect(registry.request("tool.result").map((item) => item.id)).toEqual([
      "diff",
      "subagent",
    ]);
  });
});
