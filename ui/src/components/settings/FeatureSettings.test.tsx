import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  FEATURE_DEFINITIONS,
  isFeatureEnabled,
  setFeatureEnabled,
} from "../../features";
import { setExtensionDisabled } from "../../extensionPoints/disabled";
import { extensionRegistry } from "../../extensionPoints/registry";
import { FeatureSettings } from "./FeatureSettings";

describe("FeatureSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const feature of FEATURE_DEFINITIONS) {
      setFeatureEnabled(feature.id, feature.defaultValue);
    }
  });

  afterEach(() => {
    setExtensionDisabled("test.extension", false);
    cleanup();
  });

  it("lists every feature", () => {
    render(<FeatureSettings />);

    for (const feature of FEATURE_DEFINITIONS) {
      expect(
        screen.getByRole("checkbox", { name: feature.label }),
      ).toBeInTheDocument();
    }
  });

  it("toggles a kill switch", () => {
    render(<FeatureSettings />);
    const toggle = screen.getByRole("checkbox", { name: "本地控制 API" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(isFeatureEnabled("LocalControl")).toBe(false);
    expect(toggle).not.toBeChecked();
    setFeatureEnabled("LocalControl", true);
  });

  it("toggles a registered extension point", () => {
    const dispose = extensionRegistry.register({
      id: "test.extension",
      point: "tool.result",
      value: null,
    });
    setExtensionDisabled("test.extension", false);

    render(<FeatureSettings />);

    const toggle = screen.getByRole("checkbox", { name: "test.extension" });
    expect(toggle).toBeChecked();
    expect(screen.getByText("tool.result")).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(extensionRegistry.disabled()).toContain("test.extension");
    expect(
      screen.getByRole("checkbox", { name: "test.extension" }),
    ).not.toBeChecked();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "test.extension" }),
    );

    expect(extensionRegistry.disabled()).not.toContain("test.extension");
    dispose();
  });
});
