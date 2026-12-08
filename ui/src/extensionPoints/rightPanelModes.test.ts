import { afterEach, describe, expect, it } from "vitest";
import { extensionRegistry } from "./registry";
import {
  registerRightPanelMode,
  resolveRightPanelModes,
} from "./rightPanelModes";

describe("right panel mode extensions", () => {
  afterEach(() => extensionRegistry.setDisabled([]));

  it("orders the built-in modes from files to preview", () => {
    expect(resolveRightPanelModes(() => true).map((mode) => mode.id)).toEqual([
      "files",
      "content",
      "symbols",
      "preview",
    ]);
  });

  it("hides modes whose feature is disabled", () => {
    expect(
      resolveRightPanelModes((feature) => feature === "SymbolIndex").map(
        (mode) => mode.id,
      ),
    ).toEqual(["files", "content", "symbols"]);
  });

  it("lets a registered mode change priority and label", () => {
    const dispose = registerRightPanelMode({
      id: "custom.content-first",
      point: "rightPanel.mode",
      priority: 100,
      value: { id: "content", label: "自定义内容" },
    });

    expect(resolveRightPanelModes(() => true)[0]).toMatchObject({
      id: "content",
      label: "自定义内容",
    });
    dispose();
  });

  it("lets a registered mode carry its own renderer", () => {
    const render = () => null;
    const dispose = registerRightPanelMode({
      id: "custom.notes",
      point: "rightPanel.mode",
      value: { id: "notes", label: "笔记", render },
    });

    expect(
      resolveRightPanelModes(() => true).find((mode) => mode.id === "notes")
        ?.render,
    ).toBe(render);
    dispose();
  });

  it("filters disabled modes", () => {
    extensionRegistry.setDisabled(["core.preview"]);

    expect(resolveRightPanelModes(() => true).map((mode) => mode.id)).toEqual([
      "files",
      "content",
      "symbols",
    ]);
  });
});
