import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent,  screen } from "@testing-library/react";
import { WorkspaceTrustDialog } from "./WorkspaceTrustDialog";

import { renderWithShortcuts as render } from "../test-utils";

describe("WorkspaceTrustDialog", () => {
  afterEach(cleanup);

  it("explains what trust loads and does not sandbox", () => {
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("是否信任此工作区？")).toBeInTheDocument();
    expect(screen.getByText(/repo/)).toBeInTheDocument();
    expect(screen.getByText(/AGENTS\.md/)).toBeInTheDocument();
    expect(screen.getByText(/不是沙箱/)).toBeInTheDocument();
  });

  it("calls onDecide with trusted", () => {
    const onDecide = vi.fn();
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={onDecide}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "信任并打开" }));

    expect(onDecide).toHaveBeenCalledWith("trusted");
  });

  it("calls onDecide with untrusted", () => {
    const onDecide = vi.fn();
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={onDecide}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "不加载并打开" }));

    expect(onDecide).toHaveBeenCalledWith("untrusted");
  });

  it("restores focus to the opener when closed", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const view = render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("dialog").contains(document.activeElement),
    ).toBe(true);
    view.rerender(
      <WorkspaceTrustDialog
        open={false}
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("cancels with Escape", () => {
    const onCancel = vi.fn();
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={onCancel}
      />,
    );

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onCancel).toHaveBeenCalled();
  });

  it("cancels with the cancel button", () => {
    const onCancel = vi.fn();
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(onCancel).toHaveBeenCalled();
  });

  it("shows a save error so the user can retry", () => {
    render(
      <WorkspaceTrustDialog
        open
        path="D:\\repo"
        error="disk full"
        onDecide={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("disk full");
    expect(
      screen.getByRole("button", { name: "信任并打开" }),
    ).toBeInTheDocument();
  });

  it("renders nothing when closed", () => {
    render(
      <WorkspaceTrustDialog
        open={false}
        path="D:\\repo"
        onDecide={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
