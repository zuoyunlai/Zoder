import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  FEATURE_DEFINITIONS,
  isFeatureEnabled,
  setFeatureEnabled,
} from "../../features";
import { FeatureSettings } from "./FeatureSettings";

describe("FeatureSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const feature of FEATURE_DEFINITIONS) {
      setFeatureEnabled(feature.id, feature.defaultValue);
    }
  });

  afterEach(cleanup);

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
});
