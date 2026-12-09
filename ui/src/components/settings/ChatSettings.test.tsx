import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  getDefaultMode,
  getGuardrailsEnabled,
  getModelStatusLineEnabled,
  getReplyStyle,
  getSessionBudgetUsd,
  getShowThinking,
  getSpellCheckEnabled,
  getToolCallTitlesEnabled,
  getTurnBudgetUsd,
  setDefaultMode,
  setGuardrailsEnabled,
  setModelStatusLineEnabled,
  setReplyStyle,
  setSessionBudgetUsd,
  setShowThinking,
  setSpellCheckEnabled,
  setToolCallTitlesEnabled,
  setTurnBudgetUsd,
} from "../../preferences";
import { ChatSettings } from "./ChatSettings";

describe("ChatSettings", () => {
  beforeEach(() => {
    setDefaultMode("auto");
    setReplyStyle("detailed");
    setShowThinking(true);
    setSpellCheckEnabled(false);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setModelStatusLineEnabled(false);
    setToolCallTitlesEnabled(true);
  });

  afterEach(() => {
    cleanup();
    setDefaultMode("smart_approve");
    setReplyStyle("compact");
    setShowThinking(false);
    setSpellCheckEnabled(true);
    setGuardrailsEnabled(true);
    setSessionBudgetUsd(null);
    setTurnBudgetUsd(null);
    setModelStatusLineEnabled(false);
    setToolCallTitlesEnabled(true);
  });

  it("toggles the model-visible status line", () => {
    render(<ChatSettings />);

    const toggle = screen.getByRole("checkbox", {
      name: "发送时附加状态行",
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).toBeChecked();
    expect(getModelStatusLineEnabled()).toBe(true);
  });

  it("toggles model-generated tool call titles", () => {
    render(<ChatSettings />);

    const toggle = screen.getByRole("checkbox", {
      name: "为工具调用生成可读标题",
    });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(getToolCallTitlesEnabled()).toBe(false);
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

  it("updates guardrail budgets and the enable switch", () => {
    render(<ChatSettings />);

    fireEvent.change(screen.getByLabelText("会话预算（USD）"), {
      target: { value: "5" },
    });
    expect(getSessionBudgetUsd()).toBe(5);

    fireEvent.change(screen.getByLabelText("单轮预算（USD）"), {
      target: { value: "0.5" },
    });
    expect(getTurnBudgetUsd()).toBe(0.5);

    fireEvent.click(screen.getByRole("checkbox", { name: "启用护栏" }));
    expect(getGuardrailsEnabled()).toBe(false);
  });
});
