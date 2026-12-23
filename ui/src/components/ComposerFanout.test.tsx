import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer, type ComposerFanout } from "./Composer";

afterEach(cleanup);

function renderFanout(overrides: Partial<ComposerFanout> = {}) {
  const fanout: ComposerFanout = {
    backends: [
      { value: "claude", label: "Claude" },
      { value: "codex", label: "Codex" },
    ],
    selected: ["claude"],
    onChange: vi.fn(),
    sharedWorkspace: false,
    onSharedWorkspaceChange: vi.fn(),
    ...overrides,
  };
  render(
    <Composer
      streaming={false}
      value=""
      onChange={() => {}}
      onSend={() => {}}
      onCancel={() => {}}
      fanout={fanout}
    />,
  );
  return fanout;
}

describe("Composer fan-out selector (P3 T045)", () => {
  it("selects multiple backends and defaults to independent worktrees", () => {
    const fanout = renderFanout();
    fireEvent.click(screen.getByRole("button", { name: "并行扇出后端" }));
    expect(screen.getByLabelText("Claude")).toBeChecked();
    expect(screen.getByLabelText("Codex")).not.toBeChecked();
    expect(screen.getByText("默认每个后端使用独立 worktree。")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Codex"));
    expect(fanout.onChange).toHaveBeenCalledWith(["claude", "codex"]);
    fireEvent.click(screen.getByLabelText("Claude"));
    expect(fanout.onChange).toHaveBeenCalledWith([]);
  });

  it("warns when sharing the same workspace is explicitly enabled", () => {
    const fanout = renderFanout({ sharedWorkspace: true });
    fireEvent.click(screen.getByRole("button", { name: "并行扇出后端" }));
    expect(screen.getByText("共享工作区会有并发修改风险。")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("共享同一工作区"));
    expect(fanout.onSharedWorkspaceChange).toHaveBeenCalledWith(false);
  });

  it("closes the popover when the pointer leaves or when clicking outside", () => {
    renderFanout();
    const trigger = screen.getByRole("button", { name: "并行扇出后端" });
    fireEvent.click(trigger);
    expect(screen.getByLabelText("Claude")).toBeTruthy();

    fireEvent.mouseLeave(trigger.parentElement!);
    expect(screen.queryByLabelText("Claude")).toBeNull();

    fireEvent.click(trigger);
    expect(screen.getByLabelText("Claude")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByLabelText("Claude")).toBeNull();
  });
});
