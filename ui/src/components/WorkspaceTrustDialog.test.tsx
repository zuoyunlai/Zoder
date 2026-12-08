import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkspaceTrustDialog } from "./WorkspaceTrustDialog";

describe("WorkspaceTrustDialog", () => {
  afterEach(cleanup);

  it("explains the choice and reports trust", () => {
    const onDecide = vi.fn();
    render(
      <WorkspaceTrustDialog workspace={"G:\\work"} onDecide={onDecide} />,
    );

    expect(
      screen.getByRole("dialog", { name: "是否信任此工作区？" }),
    ).toBeTruthy();
    expect(screen.getByText("G:\\work")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "信任并加载" }));
    expect(onDecide).toHaveBeenCalledWith(true);
  });

  it("reports loading without project content", () => {
    const onDecide = vi.fn();
    render(
      <WorkspaceTrustDialog workspace={"G:\\work"} onDecide={onDecide} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "不加载" }));
    expect(onDecide).toHaveBeenCalledWith(false);
  });
});
