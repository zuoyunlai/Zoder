import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  getDefaultMode,
  getReplyStyle,
  getShowThinking,
  getSpellCheckEnabled,
  setDefaultMode,
  setReplyStyle,
  setShowThinking,
  setSpellCheckEnabled,
} from "../../preferences";
import { ChatSettings } from "./ChatSettings";

describe("ChatSettings", () => {
  beforeEach(() => {
    setDefaultMode("auto");
    setReplyStyle("detailed");
    setShowThinking(true);
    setSpellCheckEnabled(false);
  });

  afterEach(() => {
    cleanup();
    setDefaultMode("smart_approve");
    setReplyStyle("compact");
    setShowThinking(false);
    setSpellCheckEnabled(true);
  });

  it("resets chat preferences after confirmation", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ChatSettings />);

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));

    expect(confirm).toHaveBeenCalled();
    expect(getDefaultMode()).toBe("smart_approve");
    expect(getReplyStyle()).toBe("compact");
    expect(getShowThinking()).toBe(false);
    expect(getSpellCheckEnabled()).toBe(true);
    confirm.mockRestore();
  });

  it("keeps preferences when the confirmation is declined", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ChatSettings />);

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));

    expect(confirm).toHaveBeenCalled();
    expect(getDefaultMode()).toBe("auto");
    expect(getReplyStyle()).toBe("detailed");
    expect(getShowThinking()).toBe(true);
    expect(getSpellCheckEnabled()).toBe(false);
    confirm.mockRestore();
  });
});
