import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setFeatureEnabled } from "../features";
import { TerminalBackendView } from "./TerminalBackendView";

afterEach(() => {
  cleanup();
  setFeatureEnabled("TerminalBackend", false);
});

describe("TerminalBackendView (Phase 5)", () => {
  it("is hidden when TerminalBackend is off", () => {
    setFeatureEnabled("TerminalBackend", false);
    render(<TerminalBackendView rawOutput={"hi"} />);
    expect(screen.queryByText("终端托管后端")).toBeNull();
  });

  it("shows cleansed transcript, raw terminal, prompt input and unsupported notices", () => {
    setFeatureEnabled("TerminalBackend", true);
    const onInput = vi.fn();
    render(<TerminalBackendView rawOutput={"\u001b[31mPrompt>\u001b[0m"} onInput={onInput} />);
    expect(screen.getByText("终端托管后端")).toBeTruthy();
    expect(screen.getByLabelText("清洗后的对话转录").textContent).toBe("Prompt>");
    expect(screen.getByLabelText("可见的原始终端").textContent).toContain("\u001b[31m");
    expect(screen.getByText(/不支持结构化审批卡/)).toBeTruthy();
    const input = screen.getByLabelText("终端输入");
    fireEvent.change(input, { target: { value: "approve" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onInput).toHaveBeenCalledWith("approve\r");
  });
});
